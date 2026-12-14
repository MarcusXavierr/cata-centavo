import type { PlanRow } from "./instalment-grouping.ts";
import {
  highestPosition,
  placeInstalments,
  sumPositions,
  type CycleContext,
  type FigureSource,
  type InstalmentPlanInput,
  type PlacedGroup,
  type Placement,
} from "./instalment-placement.ts";
import { adjustmentNotesOf, splitOffsets, type CycleResolver, type OffsetSplit } from "./instalment-reversals.ts";
import { comparePlans, purchaseDayOf } from "./instalment-presentation.ts";

export type { FigureSource, InstalmentPlanInput } from "./instalment-placement.ts";

/** Whether the final cycle came from a placed row, a projection, or nothing at all. */
export type CycleSource = "reported" | "derived" | "unknown";

export type PlanStatus = "open" | "settled" | "reversed";

export type InstalmentPlan = {
  readonly accountId: string;
  readonly merchant: string;
  readonly purchaseDate: string | null;
  readonly purchaseTotalCents: number | null;
  readonly purchaseTotalSource: FigureSource | null;
  readonly instalmentAmountCents: number;
  readonly instalmentsPaid: number;
  readonly instalmentsTotal: number;
  readonly instalmentsRemaining: number;
  readonly remainingTotalCents: number;
  readonly remainingTotalSource: FigureSource;
  readonly finalCycle: string | null;
  readonly finalCycleSource: CycleSource;
  readonly status: PlanStatus;
  readonly renewal: boolean;
};

export type InstalmentPlanDerivation = {
  readonly plans: readonly InstalmentPlan[];
  /** Ambiguities the rules refuse to resolve silently. */
  readonly notes: readonly string[];
};

type PurchaseTotal = { readonly cents: number | null; readonly source: FigureSource | null };

type FinalCycle = { readonly finalCycle: string | null; readonly finalCycleSource: CycleSource };

/** How far a plan got, once reversed positions stop counting. */
type PlanProgress = { readonly status: PlanStatus; readonly instalmentsRemaining: number };

function paidPosition(byNumber: ReadonlyMap<number, PlanRow>, context: CycleContext): number {
  let paid = 0;
  for (const [number, planRow] of byNumber) {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: the billId null guard is redundant (closedBillIds never holds null) and the position keys are distinct counters, so `>` and `>=` agree; the highest-counter test exercises the running maximum.
    if (planRow.row.billId !== null && context.closedBillIds.has(planRow.row.billId) && number > paid) {
      paid = number;
    }
  }

  return paid;
}

/** Advances a `YYYY-MM` cycle tag by whole months. */
function addMonths(cycle: string, months: number): string {
  const absolute = Number(cycle.slice(0, 4)) * 12 + (Number(cycle.slice(5, 7)) - 1) + months;
  const year = Math.trunc(absolute / 12);
  const month = (absolute % 12) + 1;

  // Stryker disable next-line StringLiteral: the year is always four digits, so padding to width four is a no-op whether the pad character is "0" or empty.
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}`;
}

/** Projects from the highest-numbered instalment the data actually places on a cycle. */
function finalCycleOf(byNumber: ReadonlyMap<number, PlanRow>, total: number, cycleOf: CycleResolver): FinalCycle {
  let anchorNumber = 0;
  let anchorCycle: string | null = null;
  for (const [number, planRow] of byNumber) {
    const cycle = cycleOf(planRow);
    // Stryker disable next-line EqualityOperator: the position map keys are distinct counters, so `>` and `>=` select the same anchor.
    if (cycle !== null && number > anchorNumber) {
      anchorNumber = number;
      anchorCycle = cycle;
    }
  }
  if (anchorCycle === null) {
    return { finalCycle: null, finalCycleSource: "unknown" };
  }
  if (anchorNumber === total) {
    return { finalCycle: anchorCycle, finalCycleSource: "reported" };
  }

  return { finalCycle: addMonths(anchorCycle, total - anchorNumber), finalCycleSource: "derived" };
}

/**
 * Reconstructs instalment purchases from a card's rows.
 *
 * `instalment-grouping.ts` decides which rows form a purchase, `instalment-reversals.ts` decides
 * which credits cancel one of its positions; everything here turns a purchase into cycles and money.
 */
export function deriveInstalmentPlans(input: InstalmentPlanInput): InstalmentPlanDerivation {
  const placement = placeInstalments(input);
  const { placed, offsets, notes } = placement;
  const plans = placed
    .map((group) => buildPlan(group, placement))
    .sort(comparePlans);
  const adjustmentNotes = placed.flatMap(({ positions }) => adjustmentNotesOf(positions, offsets.rowIds));

  return { plans, notes: [...notes, ...adjustmentNotes] };
}

function buildPlan(
  { group, renewal, positions }: PlacedGroup,
  { context, cycleOf, offsets }: Placement,
): InstalmentPlan {
  const split = splitOffsets(positions, offsets.rowIds);
  const total = group[0].total;
  const anchor = highestPosition(positions);
  const instalmentAmountCents = Math.abs(anchor.row.amountCents);
  const paid = paidPosition(split.active, context);
  const finalCycle = finalCycleOf(split.active, total, cycleOf);
  const remainingTotal = sumPositions(split, paid + 1, total, instalmentAmountCents);
  const purchaseTotal = purchaseTotalOf(split, total, instalmentAmountCents);
  const progress = planProgress(split, paid, total);

  return {
    accountId: anchor.row.accountId,
    merchant: anchor.row.descriptionNorm,
    purchaseDate: purchaseDayOf(group),
    purchaseTotalCents: purchaseTotal.cents,
    purchaseTotalSource: purchaseTotal.source,
    instalmentAmountCents,
    instalmentsPaid: paid,
    instalmentsTotal: total,
    instalmentsRemaining: progress.instalmentsRemaining,
    remainingTotalCents: remainingTotal.cents,
    remainingTotalSource: remainingTotal.source,
    finalCycle: finalCycle.finalCycle,
    finalCycleSource: finalCycle.finalCycleSource,
    status: progress.status,
    renewal,
  };
}

/** A plan whose every position was reversed owes nothing, whatever its counters say. */
function planProgress({ active, offsetNumbers }: OffsetSplit, paid: number, total: number): PlanProgress {
  if (active.size === 0) {
    return { status: "reversed", instalmentsRemaining: 0 };
  }
  const instalmentsRemaining = total - paid - offsetNumbers.size;
  if (paid === total) {
    return { status: "settled", instalmentsRemaining };
  }

  return { status: "open", instalmentsRemaining };
}

/**
 * The full purchase cost. Both figures are `null` when the lowest observed counter is above 1: the
 * leading instalments were never cached and their amounts are not recoverable.
 */
function purchaseTotalOf(split: OffsetSplit, total: number, instalmentAmountCents: number): PurchaseTotal {
  if (split.active.size === 0) {
    return { cents: 0, source: "reported" };
  }
  if (lowestPositionNumber(split.active) !== 1 && !split.offsetNumbers.has(1)) {
    return { cents: null, source: null };
  }

  return sumPositions(split, 1, total, instalmentAmountCents);
}

/** The smallest counter the data placed. The group is non-empty, so the result is always finite. */
function lowestPositionNumber(byNumber: ReadonlyMap<number, PlanRow>): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (const number of byNumber.keys()) {
    // Stryker disable next-line EqualityOperator: the position map keys are distinct counters, so `<` and `<=` select the same lowest row.
    if (number < lowest) {
      lowest = number;
    }
  }

  return lowest;
}
