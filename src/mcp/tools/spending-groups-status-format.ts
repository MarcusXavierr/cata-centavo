import type { Saved } from "../../core/aggregate.ts";
import { calendarParts, daysInMonth } from "../../core/calendar.ts";
import type { StoredSpendingGroup } from "../../core/contracts.ts";
import type { ConnectionFreshness } from "../../core/group-coverage.ts";
import type { ByThisDay, LargestRow, LimitCheck, VsAverage } from "../../core/spending-groups.ts";
import type { Projection, ScheduledItem } from "../../core/spending-projection.ts";
import type { LoadResult } from "../../core/transactions.ts";
import { toDecimal, toPercent } from "../format.ts";
import { savedField } from "./transactions-format.ts";

/** One group's month, in cents and tenths; the formatter turns it into decimals. */
export type GroupFacts = {
  readonly spentCents: number;
  readonly rows: number;
  readonly largest: LargestRow | null;
  readonly saved: Saved;
  readonly limit: LimitCheck | null;
  readonly byThisDay: readonly ByThisDay[];
  readonly vsAverage: VsAverage | null;
  readonly dataThrough: readonly { readonly connectionId: string; readonly through: string | null }[];
  readonly staleConnections: readonly ConnectionFreshness[];
  readonly projection: Projection;
};

/** A group with its facts, or the problem that kept it from being evaluated. */
export type GroupResult =
  | { readonly group: StoredSpendingGroup; readonly facts: GroupFacts }
  | { readonly group: StoredSpendingGroup; readonly problem: string };

export type StatusResponseOptions = {
  readonly month: string;
  readonly asOf: string;
  readonly groups: readonly GroupResult[];
  readonly unavailable: LoadResult["unavailable"];
};

/** The status payload. Absent facts are missing keys, never `null` (`textResult` prunes them). */
export function formatStatus(options: StatusResponseOptions): Readonly<Record<string, unknown>> {
  const { year, month } = calendarParts(options.asOf);
  return {
    month: options.month,
    asOf: options.asOf,
    daysElapsed: calendarParts(options.asOf).day,
    daysInMonth: daysInMonth(year, month),
    groups: options.groups.map(formatGroupResult),
    ...unavailableFields(options.unavailable),
  };
}

function unavailableFields(unavailable: LoadResult["unavailable"]): Readonly<Record<string, unknown>> {
  if (unavailable.length === 0) {
    return {};
  }
  return {
    unavailable,
    notice: `Some connections were unavailable, so their rows are missing from every group: ${unavailable.map(({ connectionId }) => connectionId).join(", ")}.`,
  };
}

function formatGroupResult(result: GroupResult): Readonly<Record<string, unknown>> {
  const identity = { id: result.group.id, name: result.group.name, purpose: result.group.purpose };
  if (!("facts" in result)) {
    return { ...identity, problem: result.problem };
  }
  const { facts } = result;
  return {
    ...identity,
    spent: toDecimal(facts.spentCents),
    rows: facts.rows,
    largest: largestField(facts.largest),
    ...savedField(facts.saved),
    limit: limitField(result.group.monthlyLimitCents, facts.limit),
    byThisDay: facts.byThisDay.map(({ month, spentCents, monthTotalCents }) => ({ month, spent: toDecimal(spentCents), monthTotal: toDecimal(monthTotalCents) })),
    vsAverage: averageField(facts.vsAverage),
    dataThrough: facts.dataThrough,
    staleConnections: staleField(facts.staleConnections),
    projection: projectionField(facts.projection),
  };
}

function projectionField(projection: Projection): Readonly<Record<string, unknown>> {
  const scheduledUpcoming = scheduledField(projection.scheduled);
  const committed = toDecimal(projection.committedCents);
  if (!projection.available) {
    return { available: false, reason: projection.reason, scheduledUpcoming, committed };
  }
  return {
    available: true,
    cutoff: projection.cutoff,
    monthsUsed: projection.monthsUsed,
    scheduledUpcoming,
    committed,
    usualVariableRest: { median: toDecimal(projection.rest.medianCents), min: toDecimal(projection.rest.minCents), max: toDecimal(projection.rest.maxCents) },
    expected: toDecimal(projection.expectedCents),
    min: toDecimal(projection.minCents),
    max: toDecimal(projection.maxCents),
    ...incompleteFields(projection.stale),
  };
}

function scheduledField(items: readonly ScheduledItem[]): Readonly<Record<string, unknown>> {
  return {
    total: toDecimal(items.reduce((total, item) => total - item.amountCents, 0)),
    items: items.map((item) => ({ source: item.source, description: item.description, amount: toDecimal(-item.amountCents), expectedOn: item.expectedOn, late: lateFlag(item.late) })),
  };
}

function lateFlag(late: boolean): true | undefined {
  if (late) {
    return true;
  }
  return undefined;
}

function incompleteFields(stale: readonly ConnectionFreshness[]): Readonly<Record<string, unknown>> {
  if (stale.length === 0) {
    return {};
  }
  return { incomplete: true, staleConnections: staleField(stale) };
}

function largestField(largest: LargestRow | null): Readonly<Record<string, unknown>> | undefined {
  if (largest === null) {
    return undefined;
  }
  const { row } = largest;
  return { id: row.id, date: row.localDate, description: row.descriptionNorm, amount: toDecimal(row.amountCents), sharePercent: toPercent(largest.shareTenths) };
}

function limitField(limitCents: number | null, limit: LimitCheck | null): Readonly<Record<string, unknown>> | undefined {
  if (limitCents === null || limit === null) {
    return undefined;
  }
  return { amount: toDecimal(limitCents), usedPercent: toPercent(limit.usedTenths), remaining: toDecimal(limit.remainingCents), status: limit.status };
}

function averageField(average: VsAverage | null): Readonly<Record<string, unknown>> | undefined {
  if (average === null) {
    return undefined;
  }
  let changePercent: string | undefined;
  if (average.changeTenths !== null) {
    changePercent = toPercent(average.changeTenths);
  }
  return { previousMonths: average.previousMonths, average: toDecimal(average.averageCents), changePercent };
}

/** Stale connections only when there are any; an empty list would read as "checked, all fresh" next to a group with no rows. */
export function staleField(stale: readonly ConnectionFreshness[]): readonly Readonly<Record<string, unknown>>[] | undefined {
  if (stale.length === 0) {
    return undefined;
  }
  return stale.map((entry) => ({ connectionId: entry.connectionId, lastUpdatedAt: entry.lastUpdatedAt?.toISOString(), reason: entry.reason }));
}
