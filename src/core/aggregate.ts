import { isSelfTransfer } from "./self-transfer.ts";
import type { DerivedTransaction } from "./transaction.ts";

/** The axes `summarizeTransactions` can group by. A closed vocabulary, never free text. */
export const GROUP_BY = {
  category: "category",
  month: "month",
  merchant: "merchant",
  counterparty: "counterparty",
  account: "account",
} as const;

export type GroupBy = (typeof GROUP_BY)[keyof typeof GROUP_BY];

/** How many merchants or counterparties are listed before the rest fold into "others". */
export const GROUP_CAP = 20;

type GroupMoney = {
  readonly spentCents: number;
  readonly receivedCents: number;
  /** Signed sum of every row, upcoming and self-transfers included. */
  readonly totalCents: number;
  readonly count: number;
  readonly sampleIds: readonly string[];
};

/** One key's money. `name` is a display hint only the counterparty axis has. */
export type KeyedGroup = GroupMoney & {
  readonly kind: "keyed";
  readonly key: string | null;
  readonly name: string | null;
};

/** Everything past the cap, summed, with the largest rows across all of it as the sample. */
export type OthersGroup = GroupMoney & {
  readonly kind: "others";
  readonly groupCount: number;
};

export type TransactionGroup = KeyedGroup | OthersGroup;

/** The period totals returned by the transaction domain before display labels. */
export type Aggregate = {
  readonly groups: readonly TransactionGroup[];
  readonly spentCents: number;
  readonly receivedCents: number;
  readonly upcoming: { readonly totalCents: number; readonly count: number };
};

/** A group still holding its rows, which is what lets the others bucket pick its sample across every folded group. */
export type GroupState = {
  readonly key: string | null;
  readonly rows: DerivedTransaction[];
  spentCents: number;
  receivedCents: number;
  totalCents: number;
};

type Axis = {
  readonly key: (row: DerivedTransaction) => string | null;
  readonly name: (rows: readonly DerivedTransaction[]) => string | null;
  readonly compare: (left: GroupState, right: GroupState) => number;
  readonly capped: boolean;
};

const unnamed = (): null => null;

/**
 * One entry per axis. Only the key changes between them; the money rules live
 * once, in `classify`. Category keys on the category the derivation resolved,
 * not on the leaf Pluggy sent: rolling the raw leaf up here would hide manual
 * overrides from the totals while the `categories` filter, resolved in SQL,
 * kept honouring them. Two totals for one question is the failure the PRD's
 * first rule names.
 */
const AXES: Readonly<Record<GroupBy, Axis>> = {
  category: { key: (row) => row.category, name: unnamed, compare: byMagnitude, capped: false },
  month: { key: (row) => row.localDate.slice(0, 7), name: unnamed, compare: byKey, capped: false },
  merchant: { key: (row) => row.descriptionNorm, name: unnamed, compare: bySpending, capped: true },
  counterparty: { key: (row) => row.document, name: latestCounterpartyName, compare: bySpending, capped: true },
  account: { key: (row) => row.accountId, name: unnamed, compare: bySpending, capped: false },
};

type Classification = "upcoming" | "excluded" | "spent" | "received" | "zero";

/** The one place that decides whether a row is spending, income, or neither (ADR-0002). */
function classify(row: DerivedTransaction, today: string): Classification {
  if (row.localDate > today) {
    return "upcoming";
  }
  if (isSelfTransfer(row)) {
    // Stryker disable next-line StringLiteral: "excluded" and "zero" are both "neither spent nor received"; any other label behaves the same.
    return "excluded";
  }
  // Stryker disable next-line EqualityOperator: a zero row classified as spent adds zero cents.
  if (row.amountCents < 0) {
    return "spent";
  }
  // Stryker disable next-line ConditionalExpression,EqualityOperator: a zero row classified as received adds zero cents.
  if (row.amountCents > 0) {
    return "received";
  }
  // Stryker disable next-line StringLiteral: see "excluded" above.
  return "zero";
}

export function aggregate(rows: readonly DerivedTransaction[], today: string, groupBy: GroupBy = GROUP_BY.category): Aggregate {
  const axis = AXES[groupBy];
  const groups = new Map<string | null, GroupState>();
  const totals = { spentCents: 0, receivedCents: 0, upcomingCents: 0, upcomingCount: 0 };

  for (const row of rows) {
    const classification = classify(row, today);
    addToGroup(groupFor(groups, axis.key(row)), row, classification);
    addToTotals(totals, row, classification);
  }

  const ordered = [...groups.values()].sort(axis.compare);
  return {
    groups: capGroups(ordered, { limit: limitFor(axis), name: axis.name }),
    spentCents: totals.spentCents,
    receivedCents: totals.receivedCents,
    upcoming: { totalCents: totals.upcomingCents, count: totals.upcomingCount },
  };
}

function limitFor(axis: Axis): number {
  if (axis.capped) {
    return GROUP_CAP;
  }
  return Number.POSITIVE_INFINITY;
}

function groupFor(groups: Map<string | null, GroupState>, key: string | null): GroupState {
  let group = groups.get(key);
  if (group === undefined) {
    group = { key, rows: [], spentCents: 0, receivedCents: 0, totalCents: 0 };
    groups.set(key, group);
  }
  return group;
}

function addToGroup(group: GroupState, row: DerivedTransaction, classification: Classification): void {
  group.totalCents += row.amountCents;
  group.rows.push(row);
  if (classification === "spent") {
    group.spentCents -= row.amountCents;
  }
  if (classification === "received") {
    group.receivedCents += row.amountCents;
  }
}

type Totals = {
  spentCents: number;
  receivedCents: number;
  upcomingCents: number;
  upcomingCount: number;
};

function addToTotals(totals: Totals, row: DerivedTransaction, classification: Classification): void {
  if (classification === "upcoming") {
    totals.upcomingCents += row.amountCents;
    totals.upcomingCount += 1;
  }
  if (classification === "spent") {
    totals.spentCents -= row.amountCents;
  }
  if (classification === "received") {
    totals.receivedCents += row.amountCents;
  }
}

/**
 * Keeps the first `limit` of already ordered groups and folds the rest into a
 * single others group. Pure, so a caller that orders groups its own way can
 * reuse it.
 */
export function capGroups(
  ordered: readonly GroupState[],
  options: { readonly limit: number; readonly name: (rows: readonly DerivedTransaction[]) => string | null },
): readonly TransactionGroup[] {
  const kept: TransactionGroup[] = ordered.slice(0, options.limit).map((group) => toKeyedGroup(group, options.name));
  const folded = ordered.slice(options.limit);
  if (folded.length === 0) {
    return kept;
  }
  return [...kept, toOthersGroup(folded)];
}

function toKeyedGroup(group: GroupState, name: (rows: readonly DerivedTransaction[]) => string | null): KeyedGroup {
  return { kind: "keyed", key: group.key, name: nameOf(group, name), ...moneyOf(group, group.rows) };
}

/** A bank can send a payee name without its CPF/CNPJ; those rows share the null key, so no single name belongs to it. */
function nameOf(group: GroupState, name: (rows: readonly DerivedTransaction[]) => string | null): string | null {
  if (group.key === null) {
    return null;
  }
  return name(group.rows);
}

function toOthersGroup(folded: readonly GroupState[]): OthersGroup {
  const sum = (field: "spentCents" | "receivedCents" | "totalCents"): number => folded.reduce((total, group) => total + group[field], 0);
  const merged = { spentCents: sum("spentCents"), receivedCents: sum("receivedCents"), totalCents: sum("totalCents") };
  return { kind: "others", groupCount: folded.length, ...moneyOf(merged, folded.flatMap((group) => group.rows)) };
}

function moneyOf(
  money: Pick<GroupState, "spentCents" | "receivedCents" | "totalCents">,
  rows: readonly DerivedTransaction[],
): GroupMoney {
  const sampleRows = [...rows].sort(compareSampleRows).slice(0, 10);
  return {
    spentCents: money.spentCents,
    receivedCents: money.receivedCents,
    totalCents: money.totalCents,
    count: rows.length,
    sampleIds: sampleRows.map((row) => row.id),
  };
}

/** The most recent name a document was seen with; a bank omits it on some rows. */
function latestCounterpartyName(rows: readonly DerivedTransaction[]): string | null {
  const named = rows.filter((row) => row.counterpartyName !== null);
  const latest = named.reduce<DerivedTransaction | undefined>((best, row) => moreRecent(row, best), undefined);
  return latest?.counterpartyName ?? null;
}

function moreRecent(row: DerivedTransaction, than: DerivedTransaction | undefined): DerivedTransaction {
  if (than === undefined || isMoreRecent(row, than)) {
    return row;
  }
  return than;
}

function isMoreRecent(row: DerivedTransaction, than: DerivedTransaction): boolean {
  if (row.localDate !== than.localDate) {
    // Stryker disable next-line EqualityOperator: the dates differ here, so >= and > agree.
    return row.localDate > than.localDate;
  }
  // Stryker disable next-line EqualityOperator: transaction ids are unique, so >= and > agree.
  return row.id > than.id;
}

function compareSampleRows(left: DerivedTransaction, right: DerivedTransaction): number {
  const amountDifference = Math.abs(right.amountCents) - Math.abs(left.amountCents);
  if (amountDifference !== 0) {
    return amountDifference;
  }
  return left.id.localeCompare(right.id);
}

function byMagnitude(left: GroupState, right: GroupState): number {
  const totalDifference = Math.abs(right.totalCents) - Math.abs(left.totalCents);
  if (totalDifference !== 0) {
    return totalDifference;
  }
  return byKey(left, right);
}

function bySpending(left: GroupState, right: GroupState): number {
  const spentDifference = right.spentCents - left.spentCents;
  if (spentDifference !== 0) {
    return spentDifference;
  }
  return byKey(left, right);
}

function byKey(left: GroupState, right: GroupState): number {
  return sortKey(left).localeCompare(sortKey(right));
}

/** A null key (uncategorized, no counterparty) sorts first among ties. */
function sortKey(group: GroupState): string {
  return group.key ?? "";
}
