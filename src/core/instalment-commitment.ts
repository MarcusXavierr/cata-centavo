import {
  highestPosition,
  placeInstalments,
  sumPositions,
  type InstalmentPlanInput,
  type PlacedGroup,
  type Placement,
} from "./instalment-placement.ts";
import { splitOffsets } from "./instalment-reversals.ts";

/**
 * The instalments the open bill implies but the feed has not published yet, in bill sign.
 *
 * It reads the same plan identity as `listInstalmentPlans`, and counts from a different place: the
 * plan list owes everything after the last paid position, while the bill owes only what comes
 * after the position it already carries. A plan with no position on the open cycle implies
 * nothing here, because its future rows are already counted as materialized.
 *
 * A renewal (a counter that restarted at 1 after completing) is a perpetual fee, not a purchase,
 * so it implies nothing: ADR 0009.
 */
export function impliedInstalmentCents(input: InstalmentPlanInput): number {
  const placement = placeInstalments(input);
  let cents = 0;
  for (const placed of placement.placed) {
    if (placed.renewal) {
      continue;
    }
    cents += impliedByPlan(placed, placement);
  }

  return cents;
}

function impliedByPlan({ group, positions }: PlacedGroup, { offsets, cycleOf, context }: Placement): number {
  const split = splitOffsets(positions, offsets.rowIds);
  let current = Number.POSITIVE_INFINITY;
  for (const [number, planRow] of split.active) {
    // Stryker disable next-line EqualityOperator: the position map keys are distinct counters, so `<` and `<=` select the same lowest position.
    if (number < current && cycleOf(planRow) === context.openCycle) {
      current = number;
    }
  }
  // With no position on the open cycle, `current` stays infinite and the range below is empty.
  const instalmentAmountCents = Math.abs(highestPosition(positions).row.amountCents);

  return sumPositions(split, current + 1, group[0].total, instalmentAmountCents).cents;
}
