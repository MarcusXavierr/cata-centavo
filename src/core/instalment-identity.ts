import {
  bucketByInstant,
  debitRows,
  reconcileResiduals,
  segmentResiduals,
  type PlanGroup,
} from "./instalment-grouping.ts";
import type { DerivedTransaction } from "./transaction.ts";

/** One purchase as plan identity reads it, with whether its counter restarted on either side. */
export type IdentifiedGroup = {
  readonly group: PlanGroup;
  /** This run restarted at 1 after the previous run of the same merchant completed. */
  readonly renewal: boolean;
  /** The next run of the same merchant restarted at 1 after this one completed. */
  readonly renewed: boolean;
};

export type PlanIdentity = {
  readonly groups: readonly IdentifiedGroup[];
  /** Ambiguities the rules refuse to resolve silently. */
  readonly notes: readonly string[];
};

/**
 * The card's purchases: the grouping passes of `instalment-grouping.ts`, run once and in order.
 * The plan list, the bill summary and recurring detection all read identity through here, so no
 * consumer can run the passes in its own order.
 */
export function identifyPlans(rows: readonly DerivedTransaction[]): PlanIdentity {
  const { buckets, residual } = bucketByInstant(debitRows(rows));
  const reconciled = reconcileResiduals(buckets, residual);
  const groups: readonly IdentifiedGroup[] = [
    ...reconciled.buckets.map((group) => ({ group, renewal: false, renewed: false })),
    ...segmentResiduals(reconciled.residual),
  ];

  return { groups, notes: reconciled.notes };
}

/**
 * Ids of rows whose counter is perpetual: a run that restarted at 1 after completing, and the run
 * it restarted from. That is a fee billed as instalments (12/12, then 1/12), not a purchase.
 */
export function perpetualCounterRowIds(rows: readonly DerivedTransaction[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const { group, renewal, renewed } of identifyPlans(rows).groups) {
    if (!renewal && !renewed) {
      continue;
    }
    for (const { row } of group) {
      ids.add(row.id);
    }
  }

  return ids;
}
