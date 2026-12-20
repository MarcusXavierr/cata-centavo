import { cardBucketKey, type NamedCardRef } from "./cards.ts";
import { isManualCategory } from "./category-source.ts";
import { capGroups, GROUP_CAP, type GroupState, type TransactionGroup } from "./group-cap.ts";
import { isInvestment, isSavingsPot } from "./money-kept.ts";
import { isExcludedTransfer } from "./self-transfer.ts";
import type { DerivedTransaction } from "./transaction.ts";

export { capGroups, GROUP_CAP } from "./group-cap.ts";
export type { GroupMoney, GroupState, KeyedGroup, OthersGroup, TransactionGroup } from "./group-cap.ts";

/** The axes `summarizeTransactions` can group by. A closed vocabulary, never free text. */
export const GROUP_BY = {
  category: "category",
  month: "month",
  merchant: "merchant",
  counterparty: "counterparty",
  account: "account",
  subcategory: "subcategory",
  card: "card",
} as const;

export type GroupBy = (typeof GROUP_BY)[keyof typeof GROUP_BY];

/**
 * A row as the spending totals read it. A card row counted by bill carries the
 * month of the bill it landed on, and the month axis groups it there rather
 * than under its own date (ADR-0010). `billPayment` marks one side of a bill
 * payment of a connected card, or a card credit its own bill lists as a
 * payment, stamped by the read (ADR-0018, ADR-0022). `namedCard` is the card
 * the user named that the row was paid with, stamped by the read from the
 * user's named cards; only the card axis reads it (ADR-0023).
 */
export type CountedTransaction = DerivedTransaction & { readonly billMonth?: string; readonly billPayment?: true; readonly namedCard?: NamedCardRef };

/** Money put into investments or savings pots, and money taken back out, both as magnitudes (ADR-0013). */
export type Saved = { readonly depositedCents: number; readonly withdrawnCents: number };

/** The period totals returned by the transaction domain before display labels. */
export type Aggregate = {
  readonly groups: readonly TransactionGroup[];
  readonly spentCents: number;
  readonly receivedCents: number;
  readonly saved: Saved;
  readonly upcoming: { readonly totalCents: number; readonly count: number };
};

type Axis = {
  readonly key: (row: CountedTransaction) => string | null;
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
  month: { key: (row) => row.billMonth ?? row.localDate.slice(0, 7), name: unnamed, compare: byKey, capped: false },
  merchant: { key: (row) => row.descriptionNorm, name: unnamed, compare: bySpending, capped: true },
  counterparty: { key: (row) => row.document, name: latestCounterpartyName, compare: bySpending, capped: true },
  account: { key: (row) => row.accountId, name: unnamed, compare: bySpending, capped: false },
  // A row without a subcategory keys on its group, one bucket per parent, so the groups still add up (ADR-0011).
  subcategory: { key: (row) => row.subcategory ?? row.category, name: unnamed, compare: byMagnitude, capped: false },
  // A named card, else account + last four; a row without a number keys on its account's "sem cartão" bucket (ADR-0023).
  card: { key: cardBucketKey, name: unnamed, compare: bySpending, capped: true },
};

export type Classification = "upcoming" | "saved" | "excluded" | "spent" | "received" | "zero";

type Rule = { readonly applies: (row: CountedTransaction) => boolean; readonly outcome: Classification };

/**
 * First match wins, after the date check and before the sign. The order is the
 * decision (ADR-0013): a savings pot is saved even when it is also an own
 * transfer, unless the user corrected its category, and an own transfer is
 * excluded before its category could make it an investment. One side of a
 * bill payment of a connected card is excluded unless the user corrected that
 * row, and the correction moves only that row (ADR-0018).
 */
const RULES: readonly Rule[] = [
  { applies: (row) => isSavingsPot(row) && !isManualCategory(row), outcome: "saved" },
  { applies: (row) => row.billPayment === true && !isManualCategory(row), outcome: "excluded" },
  // Stryker disable next-line StringLiteral: "excluded" and "zero" are both "neither spent nor received"; any other label behaves the same.
  { applies: isExcludedTransfer, outcome: "excluded" },
  { applies: isInvestment, outcome: "saved" },
];

/** The one place that decides whether a row is spending, income, saved, or neither (ADR-0002). */
function classify(row: CountedTransaction, today: string): Classification {
  if (row.localDate > today) {
    return "upcoming";
  }
  const rule = RULES.find((candidate) => candidate.applies(row));
  if (rule !== undefined) {
    return rule.outcome;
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

export function aggregate(rows: readonly CountedTransaction[], today: string, groupBy: GroupBy = GROUP_BY.category): Aggregate {
  const { states, ...totals } = groupRows(rows, today, groupBy);
  return { ...totals, groups: capGroups(states, { limit: groupLimit(groupBy), name: AXES[groupBy].name }) };
}

/** One period grouped on one axis, before any cap: every key's state in the axis order, plus the period totals. */
export type GroupedRows = {
  readonly states: readonly GroupState[];
  readonly spentCents: number;
  readonly receivedCents: number;
  readonly saved: Saved;
  readonly upcoming: { readonly totalCents: number; readonly count: number };
};

/** The grouping engine behind `aggregate`, uncapped, so a caller can join two periods before deciding what to fold. */
export function groupRows(rows: readonly CountedTransaction[], today: string, groupBy: GroupBy = GROUP_BY.category): GroupedRows {
  const axis = AXES[groupBy];
  const groups = new Map<string | null, GroupState>();
  const totals: Totals = { ...noMoney(), upcomingCents: 0, upcomingCount: 0 };

  for (const row of rows) {
    const classification = classify(row, today);
    addToGroup(groupFor(groups, axis.key(row)), row, classification);
    addToTotals(totals, row, classification);
  }

  return {
    states: [...groups.values()].sort(axis.compare),
    spentCents: totals.spentCents,
    receivedCents: totals.receivedCents,
    saved: { depositedCents: totals.savedDepositedCents, withdrawnCents: totals.savedWithdrawnCents },
    upcoming: { totalCents: totals.upcomingCents, count: totals.upcomingCount },
  };
}

/** How many groups an axis lists before the rest fold into "Outros": the cap for merchants, counterparties and cards, no limit otherwise. */
export function groupLimit(groupBy: GroupBy): number {
  if (AXES[groupBy].capped) {
    return GROUP_CAP;
  }
  return Number.POSITIVE_INFINITY;
}

/** The display name an axis gives a group from its rows; only counterparties have one. */
export function groupName(groupBy: GroupBy, rows: readonly DerivedTransaction[]): string | null {
  return AXES[groupBy].name(rows);
}

function groupFor(groups: Map<string | null, GroupState>, key: string | null): GroupState {
  let group = groups.get(key);
  if (group === undefined) {
    group = { key, rows: [], ...noMoney(), totalCents: 0 };
    groups.set(key, group);
  }
  return group;
}

/** What a group and the period totals both accumulate, one field per figure the tools report. */
type Money = {
  spentCents: number;
  receivedCents: number;
  savedDepositedCents: number;
  savedWithdrawnCents: number;
};

function noMoney(): Money {
  return { spentCents: 0, receivedCents: 0, savedDepositedCents: 0, savedWithdrawnCents: 0 };
}

/** Money put in goes to deposited and money taken out to withdrawn, both as magnitudes; a zero row adds nothing. */
function addSaved(money: Money, amountCents: number): void {
  if (amountCents < 0) {
    money.savedDepositedCents -= amountCents;
  }
  // Stryker disable next-line ConditionalExpression,EqualityOperator: a zero row adds zero cents to withdrawn.
  if (amountCents > 0) {
    money.savedWithdrawnCents += amountCents;
  }
}

/** What each outcome does to a group's money, shared by the groups and the totals. Outcomes not listed add nothing. */
const ADDERS: ReadonlyMap<Classification, (money: Money, amountCents: number) => void> = new Map([
  ["spent", (money: Money, amountCents: number) => { money.spentCents -= amountCents; }],
  ["received", (money: Money, amountCents: number) => { money.receivedCents += amountCents; }],
  ["saved", addSaved],
]);

function addMoney(money: Money, row: DerivedTransaction, classification: Classification): void {
  ADDERS.get(classification)?.(money, row.amountCents);
}

function addToGroup(group: GroupState, row: DerivedTransaction, classification: Classification): void {
  group.totalCents += row.amountCents;
  group.rows.push(row);
  addMoney(group, row, classification);
}

type Totals = Money & {
  upcomingCents: number;
  upcomingCount: number;
};

function addToTotals(totals: Totals, row: DerivedTransaction, classification: Classification): void {
  if (classification === "upcoming") {
    totals.upcomingCents += row.amountCents;
    totals.upcomingCount += 1;
  }
  addMoney(totals, row, classification);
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
