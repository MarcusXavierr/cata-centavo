import { groupLimit, groupName, groupRows, type CountedTransaction, type GroupBy, type GroupedRows, type Saved } from "./aggregate.ts";
import { daysBetween } from "./date.ts";
import type { GroupState } from "./group-cap.ts";

/** One side of the comparison: the range asked for and the rows counted in it. */
export type ComparePeriod = {
  readonly startDate: string;
  readonly endDate: string;
  readonly rows: readonly CountedTransaction[];
};

/** What one period spent, how many days it covers (both ends included) and the whole-cent daily average. */
export type PeriodSpending = {
  readonly startDate: string;
  readonly endDate: string;
  readonly days: number;
  readonly spentCents: number;
  readonly spentPerDayCents: number;
  readonly upcoming: { readonly totalCents: number; readonly count: number };
  /** What the period set aside; never part of the comparison itself (ADR-0013). */
  readonly saved: Saved;
};

type ChangeMoney = {
  readonly spentACents: number;
  readonly spentBCents: number;
  /** `spentB − spentA`. */
  readonly changeCents: number;
  /** The change relative to `spentA` in tenths of a percent, or null when `spentA` is zero or the group is new or gone. */
  readonly changeTenths: number | null;
};

export type SpendingStatus = "new" | "gone" | "changed";

export type KeyedChange = ChangeMoney & {
  readonly kind: "keyed";
  readonly key: string | null;
  readonly name: string | null;
  readonly status: SpendingStatus;
};

export type OthersChange = ChangeMoney & {
  readonly kind: "others";
  readonly groupCount: number;
};

export type SpendingChange = KeyedChange | OthersChange;

export type SpendingComparison = {
  readonly periodA: PeriodSpending;
  readonly periodB: PeriodSpending;
  readonly changeCents: number;
  readonly changeTenths: number | null;
  readonly changes: readonly SpendingChange[];
};

export type CompareSpendingInput = {
  readonly periodA: ComparePeriod;
  readonly periodB: ComparePeriod;
  readonly today: string;
  readonly groupBy: GroupBy;
};

type Pair = {
  readonly key: string | null;
  readonly a: GroupState | undefined;
  readonly b: GroupState | undefined;
};

/**
 * What changed between two periods, group by group, on spending only (ADR-0006).
 * Both periods are grouped uncapped and joined by key before the top of the
 * list is taken, so a merchant that sat in one period's "Outros" still matches
 * its other half instead of showing up as new.
 */
export function compareSpending(input: CompareSpendingInput): SpendingComparison {
  const groupedA = groupRows(input.periodA.rows, input.today, input.groupBy);
  const groupedB = groupRows(input.periodB.rows, input.today, input.groupBy);
  const changeCents = groupedB.spentCents - groupedA.spentCents;
  const ordered = joinByKey(groupedA.states, groupedB.states)
    .map((pair) => toKeyedChange(pair, input.groupBy))
    .filter((change) => change.spentACents > 0 || change.spentBCents > 0)
    .sort(byChange);
  return {
    periodA: periodSpending(input.periodA, groupedA),
    periodB: periodSpending(input.periodB, groupedB),
    changeCents,
    changeTenths: changeTenths(groupedA.spentCents, changeCents),
    changes: capChanges(ordered, groupLimit(input.groupBy)),
  };
}

function periodSpending(period: ComparePeriod, grouped: GroupedRows): PeriodSpending {
  const days = daysBetween(period.startDate, period.endDate) + 1;
  return {
    startDate: period.startDate,
    endDate: period.endDate,
    days,
    spentCents: grouped.spentCents,
    spentPerDayCents: Math.floor((2 * grouped.spentCents + days) / (2 * days)),
    upcoming: grouped.upcoming,
    saved: grouped.saved,
  };
}

/** A full outer join: every key either period has, the null key included. */
function joinByKey(statesA: readonly GroupState[], statesB: readonly GroupState[]): readonly Pair[] {
  const pairs = new Map<string | null, Pair>();
  for (const a of statesA) {
    pairs.set(a.key, { key: a.key, a, b: undefined });
  }
  for (const b of statesB) {
    pairs.set(b.key, { key: b.key, a: pairs.get(b.key)?.a, b });
  }
  return [...pairs.values()];
}

function toKeyedChange(pair: Pair, groupBy: GroupBy): KeyedChange {
  const spentACents = pair.a?.spentCents ?? 0;
  const spentBCents = pair.b?.spentCents ?? 0;
  const status = statusOf(spentACents, spentBCents);
  const changeCents = spentBCents - spentACents;
  return {
    kind: "keyed",
    key: pair.key,
    name: nameOf(pair, groupBy),
    status,
    spentACents,
    spentBCents,
    changeCents,
    changeTenths: keyedTenths(status, spentACents, changeCents),
  };
}

function statusOf(spentACents: number, spentBCents: number): SpendingStatus {
  if (spentACents === 0) {
    return "new";
  }
  if (spentBCents === 0) {
    return "gone";
  }
  return "changed";
}

/** A new or gone group has no percent, even the computable −100% of a gone one: the status already says it. */
function keyedTenths(status: SpendingStatus, spentACents: number, changeCents: number): number | null {
  if (status !== "changed") {
    return null;
  }
  return changeTenths(spentACents, changeCents);
}

/** Same rule as `aggregate`: a null key (no counterparty) has no single name. */
function nameOf(pair: Pair, groupBy: GroupBy): string | null {
  if (pair.key === null) {
    return null;
  }
  return groupName(groupBy, [pair.a, pair.b].flatMap((state) => state?.rows ?? []));
}

/**
 * `change / spentA × 100` in tenths of a percent, rounded half away from zero,
 * in integer arithmetic on the magnitude so no float ever touches the money.
 */
function changeTenths(spentACents: number, changeCents: number): number | null {
  if (spentACents === 0) {
    return null;
  }
  const tenths = Math.floor((2 * Math.abs(changeCents) * 1000 + spentACents) / (2 * spentACents));
  // Stryker disable next-line EqualityOperator: a zero change gives zero tenths, and `0 - 0` is `+0`, so `<=` returns the same value.
  if (changeCents < 0) {
    // `0 - 0` is `+0`, where `-tenths` would hand a negative zero to the formatter.
    return 0 - tenths;
  }
  return tenths;
}

/** Largest movement first, either direction; ties by key with the null key first (ADR-0002). */
function byChange(left: KeyedChange, right: KeyedChange): number {
  const difference = Math.abs(right.changeCents) - Math.abs(left.changeCents);
  if (difference !== 0) {
    return difference;
  }
  return (left.key ?? "").localeCompare(right.key ?? "");
}

function capChanges(ordered: readonly KeyedChange[], limit: number): readonly SpendingChange[] {
  const folded = ordered.slice(limit);
  if (folded.length === 0) {
    return ordered;
  }
  return [...ordered.slice(0, limit), toOthersChange(folded)];
}

function toOthersChange(folded: readonly KeyedChange[]): OthersChange {
  const sum = (field: "spentACents" | "spentBCents"): number => folded.reduce((total, change) => total + change[field], 0);
  const spentACents = sum("spentACents");
  const spentBCents = sum("spentBCents");
  const changeCents = spentBCents - spentACents;
  return { kind: "others", groupCount: folded.length, spentACents, spentBCents, changeCents, changeTenths: changeTenths(spentACents, changeCents) };
}
