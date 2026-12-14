import { isFutureCycle, type Bill } from "./bill.ts";
import { asGroup, type PlanGroup, type PlanRow } from "./instalment-grouping.ts";
import { identifyPlans } from "./instalment-identity.ts";
import { resolveOffsets, type CycleResolver, type OffsetResolution, type OffsetSplit } from "./instalment-reversals.ts";
import type { DerivedTransaction } from "./transaction.ts";

/**
 * Plan identity placed on billing cycles: which purchases the card holds, which cycle each of
 * their rows sits on, and which positions a credit reversed. The plan list and the bill summary
 * both start here and differ only in what they count.
 */

/** Whether a money figure was published by the bank or projected from the instalments that were. */
export type FigureSource = "reported" | "estimated";

export type Money = { readonly cents: number; readonly source: FigureSource };

export type InstalmentPlanInput = {
  readonly rows: readonly DerivedTransaction[];
  readonly bills: readonly Bill[];
  /** The cycle currently accumulating, tagged by the month it falls due, or null when unidentifiable. */
  readonly openCycle: string | null;
  readonly today: string;
};

/** What the position and cycle rules need, resolved once per card. */
export type CycleContext = {
  readonly cycleByBillId: ReadonlyMap<string, string>;
  readonly closedBillIds: ReadonlySet<string>;
  readonly openCycle: string | null;
};

/** A group with its positions already materialized, so no pass has to recompute them. */
export type PlacedGroup = {
  readonly group: PlanGroup;
  readonly renewal: boolean;
  readonly renewed: boolean;
  readonly positions: ReadonlyMap<number, PlanRow>;
};

export type Placement = {
  readonly placed: readonly PlacedGroup[];
  readonly offsets: OffsetResolution;
  readonly cycleOf: CycleResolver;
  readonly context: CycleContext;
  /** Ambiguities the rules refuse to resolve silently. */
  readonly notes: readonly string[];
};

/** Identifies the card's purchases, places them on cycles and resolves which positions were reversed. */
export function placeInstalments(input: InstalmentPlanInput): Placement {
  const context = cycleContext(input);
  const identity = identifyPlans(input.rows);
  const placed = identity.groups.map(({ group, renewal, renewed }) => ({
    group,
    renewal,
    renewed,
    positions: positionsOf(group),
  }));
  const cycleOf: CycleResolver = (planRow) => cycleOfRow(planRow, context);
  const offsets = resolveOffsets({
    positions: placed.flatMap(({ positions }) => [...positions.values()]),
    rows: input.rows,
    cycleOf,
  });

  return { placed, offsets, cycleOf, context, notes: [...identity.notes, ...offsets.notes] };
}

function cycleContext(input: InstalmentPlanInput): CycleContext {
  const cycleByBillId = new Map<string, string>();
  const closedBillIds = new Set<string>();
  for (const candidate of input.bills) {
    cycleByBillId.set(candidate.id, candidate.dueDate.slice(0, 7));
    if (billIsClosed(candidate, input.openCycle, input.today)) {
      closedBillIds.add(candidate.id);
    }
  }

  return { cycleByBillId, closedBillIds, openCycle: input.openCycle };
}

/**
 * A bill is closed when its cycle precedes the open one. Without an open cycle the closing date has
 * to answer, and a bill publishing neither counts as open, because the tool must never report a
 * smaller debt than the data supports.
 */
function billIsClosed(candidate: Bill, openCycle: string | null, today: string): boolean {
  if (openCycle !== null) {
    // Stryker disable next-line MethodExpression: `dueDate` is YYYY-MM-DD and `openCycle` is YYYY-MM, so the lexicographic comparison is decided by the shared seven-char prefix — the slice cannot change the result.
    return candidate.dueDate.slice(0, 7) < openCycle;
  }

  // Stryker disable next-line ConditionalExpression: the null guard is redundant — a null closingDate coerces to NaN and is already false in the `< today` comparison.
  return candidate.closingDate !== null && candidate.closingDate < today;
}

/** The cycle a row provably sits on, or null when nothing places it. */
function cycleOfRow(planRow: PlanRow, context: CycleContext): string | null {
  if (planRow.row.billId !== null) {
    return context.cycleByBillId.get(planRow.row.billId) ?? null;
  }
  // Stryker disable next-line ConditionalExpression: the openCycle null check is redundant — short-circuiting here and falling through to return the (null) openCycle produce the same null.
  if (context.openCycle === null || isFutureCycle(planRow.row.billForecastDate, context.openCycle)) {
    return null;
  }

  return context.openCycle;
}

/** One row per counter. A duplicated counter keeps the oldest row, which is the posted one. */
function positionsOf(group: PlanGroup): ReadonlyMap<number, PlanRow> {
  const byNumber = new Map<number, PlanRow>();
  for (const planRow of group) {
    if (!byNumber.has(planRow.number)) {
      byNumber.set(planRow.number, planRow);
    }
  }

  return byNumber;
}

export function highestPosition(byNumber: ReadonlyMap<number, PlanRow>): PlanRow {
  let highest: PlanRow | null = null;
  for (const planRow of byNumber.values()) {
    // Stryker disable next-line EqualityOperator: the position map keys are distinct counters, so `>` and `>=` select the same highest row.
    if (highest === null || planRow.number > highest.number) {
      highest = planRow;
    }
  }

  // Stryker disable next-line ConditionalExpression: callers pass a non-empty position map, so `highest` is always set and this guard always passes.
  if (highest !== null) {
    return highest;
  }
  // Stryker disable next-line ArrayDeclaration: unreachable — the map is non-empty, so the fallback never runs.
  return asGroup([])[0];
}

/** Sums positions in `[from, to]`, using the published amount wherever there is one. */
export function sumPositions({ active, offsetNumbers }: OffsetSplit, from: number, to: number, instalmentAmountCents: number): Money {
  let cents = 0;
  let source: FigureSource = "reported";
  for (let position = from; position <= to; position += 1) {
    if (offsetNumbers.has(position)) {
      continue;
    }
    const planRow = active.get(position);
    if (planRow === undefined) {
      cents += instalmentAmountCents;
      source = "estimated";
      continue;
    }
    cents += Math.abs(planRow.row.amountCents);
  }

  return { cents, source };
}
