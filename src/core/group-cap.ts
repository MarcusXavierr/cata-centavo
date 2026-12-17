import type { DerivedTransaction } from "./transaction.ts";

/** How many merchants or counterparties are listed before the rest fold into "others". */
export const GROUP_CAP = 20;

export type GroupMoney = {
  readonly spentCents: number;
  readonly receivedCents: number;
  /** Money set aside in investments or savings pots, and money taken back out, as magnitudes (ADR-0013). */
  readonly savedDepositedCents: number;
  readonly savedWithdrawnCents: number;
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

/** A group still holding its rows, which is what lets the others bucket pick its sample across every folded group. */
export type GroupState = {
  readonly key: string | null;
  readonly rows: DerivedTransaction[];
  spentCents: number;
  receivedCents: number;
  savedDepositedCents: number;
  savedWithdrawnCents: number;
  totalCents: number;
};

/** The money fields a group sums, which is every field the others bucket must carry too. */
type MoneyField = "spentCents" | "receivedCents" | "savedDepositedCents" | "savedWithdrawnCents" | "totalCents";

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
  const sum = (field: MoneyField): number => folded.reduce((total, group) => total + group[field], 0);
  const merged = {
    spentCents: sum("spentCents"),
    receivedCents: sum("receivedCents"),
    savedDepositedCents: sum("savedDepositedCents"),
    savedWithdrawnCents: sum("savedWithdrawnCents"),
    totalCents: sum("totalCents"),
  };
  return { kind: "others", groupCount: folded.length, ...moneyOf(merged, folded.flatMap((group) => group.rows)) };
}

function moneyOf(
  money: Pick<GroupState, MoneyField>,
  rows: readonly DerivedTransaction[],
): GroupMoney {
  const sampleRows = [...rows].sort(compareSampleRows).slice(0, 10);
  return {
    spentCents: money.spentCents,
    receivedCents: money.receivedCents,
    savedDepositedCents: money.savedDepositedCents,
    savedWithdrawnCents: money.savedWithdrawnCents,
    totalCents: money.totalCents,
    count: rows.length,
    sampleIds: sampleRows.map((row) => row.id),
  };
}

function compareSampleRows(left: DerivedTransaction, right: DerivedTransaction): number {
  const amountDifference = Math.abs(right.amountCents) - Math.abs(left.amountCents);
  if (amountDifference !== 0) {
    return amountDifference;
  }
  return left.id.localeCompare(right.id);
}
