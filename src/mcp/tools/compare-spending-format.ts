import type { Account } from "../../core/account.ts";
import type { GroupBy } from "../../core/aggregate.ts";
import type { PeriodSpending, SpendingChange, SpendingComparison } from "../../core/compare-spending.ts";
import { toDecimal, toPercent } from "../format.ts";
import { formatCards, KEY_FIELDS, labelOf, type CardCounting } from "./transactions-format.ts";

export type SerializeComparisonOptions = {
  readonly comparison: SpendingComparison;
  /** How each period counted its card rows. */
  readonly counting: { readonly periodA: CardCounting; readonly periodB: CardCounting };
  readonly groupBy: GroupBy;
  readonly currency: string;
  readonly accounts: readonly Account[];
  readonly dataThrough: ReadonlyMap<string, string>;
};

/**
 * The `compareSpending` payload: money as decimal strings, percent with one
 * decimal, every group labelled the way `summarizeTransactions` labels it. A
 * missing percent is `null` here and pruned before it reaches the wire.
 */
export function serializeComparison(options: SerializeComparisonOptions): unknown {
  const { comparison, groupBy, accounts } = options;
  return {
    groupBy,
    currency: options.currency,
    periodA: serializePeriod(comparison.periodA, options.counting.periodA, accounts),
    periodB: serializePeriod(comparison.periodB, options.counting.periodB, accounts),
    change: toDecimal(comparison.changeCents),
    changePercent: percentOf(comparison.changeTenths),
    groups: comparison.changes.map((change) => serializeChange(change, groupBy, accounts)),
    accountsCovered: accounts.length,
    dataThrough: [...options.dataThrough].map(([connectionId, through]) => ({ connectionId, through })),
  };
}

function serializePeriod(period: PeriodSpending, counting: CardCounting, accounts: readonly Account[]): unknown {
  return {
    from: period.startDate,
    to: period.endDate,
    days: period.days,
    spent: toDecimal(period.spentCents),
    spentPerDay: toDecimal(period.spentPerDayCents),
    ...upcomingField(period.upcoming),
    ...formatCards(counting, accounts),
  };
}

function upcomingField(upcoming: PeriodSpending["upcoming"]): Readonly<Record<string, unknown>> {
  if (upcoming.count === 0) {
    return {};
  }
  return { upcoming: { total: toDecimal(upcoming.totalCents), count: upcoming.count } };
}

function serializeChange(change: SpendingChange, groupBy: GroupBy, accounts: readonly Account[]): unknown {
  const money = {
    spentA: toDecimal(change.spentACents),
    spentB: toDecimal(change.spentBCents),
    change: toDecimal(change.changeCents),
    changePercent: percentOf(change.changeTenths),
  };
  if (change.kind === "others") {
    return { others: true, label: "Outros", groupCount: change.groupCount, ...money };
  }
  return { [KEY_FIELDS[groupBy]]: change.key, label: labelOf(groupBy, change, accounts), status: change.status, ...money };
}

function percentOf(tenths: number | null): string | null {
  if (tenths === null) {
    return null;
  }
  return toPercent(tenths);
}
