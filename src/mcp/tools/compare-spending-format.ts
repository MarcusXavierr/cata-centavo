import type { Account } from "../../core/account.ts";
import type { GroupBy } from "../../core/aggregate.ts";
import type { NamedCard } from "../../core/cards.ts";
import type { PeriodSpending, SpendingChange, SpendingComparison } from "../../core/compare-spending.ts";
import type { SubcategoryGap } from "../../core/subcategory-coverage.ts";
import { toDecimal, toPercent } from "../format.ts";
import { spentGapsField } from "./category-format.ts";
import { formatCards, keyFieldsOf, labelOf, savedField, type CardCounting, type LabelContext } from "./transactions-format.ts";

export type SerializeComparisonOptions = {
  readonly comparison: SpendingComparison;
  /** How each period counted its card rows. */
  readonly counting: { readonly periodA: CardCounting; readonly periodB: CardCounting };
  readonly groupBy: GroupBy;
  readonly currency: string;
  readonly accounts: readonly Account[];
  /** The user's named cards, which the card axis labels its groups with. */
  readonly namedCards: readonly NamedCard[];
  readonly dataThrough: ReadonlyMap<string, string>;
  /** Each period's lower-bound report; `null` when the request did not filter or group by a subcategory. */
  readonly gaps: { readonly periodA: readonly SubcategoryGap[] | null; readonly periodB: readonly SubcategoryGap[] | null };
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
    periodA: serializePeriod(comparison.periodA, options.counting.periodA, accounts, options.gaps.periodA),
    periodB: serializePeriod(comparison.periodB, options.counting.periodB, accounts, options.gaps.periodB),
    change: toDecimal(comparison.changeCents),
    changePercent: percentOf(comparison.changeTenths),
    groups: comparison.changes.map((change) => serializeChange(change, groupBy, { accounts, namedCards: options.namedCards })),
    accountsCovered: accounts.length,
    dataThrough: [...options.dataThrough].map(([connectionId, through]) => ({ connectionId, through })),
  };
}

function serializePeriod(period: PeriodSpending, counting: CardCounting, accounts: readonly Account[], gaps: readonly SubcategoryGap[] | null): unknown {
  return {
    from: period.startDate,
    to: period.endDate,
    days: period.days,
    spent: toDecimal(period.spentCents),
    spentPerDay: toDecimal(period.spentPerDayCents),
    ...savedField(period.saved),
    ...upcomingField(period.upcoming),
    ...formatCards(counting, accounts),
    withoutSubcategory: spentGapsField(gaps),
  };
}

function upcomingField(upcoming: PeriodSpending["upcoming"]): Readonly<Record<string, unknown>> {
  if (upcoming.count === 0) {
    return {};
  }
  return { upcoming: { total: toDecimal(upcoming.totalCents), count: upcoming.count } };
}

function serializeChange(change: SpendingChange, groupBy: GroupBy, context: LabelContext): unknown {
  const money = {
    spentA: toDecimal(change.spentACents),
    spentB: toDecimal(change.spentBCents),
    change: toDecimal(change.changeCents),
    changePercent: percentOf(change.changeTenths),
  };
  if (change.kind === "others") {
    return { others: true, label: "Outros", groupCount: change.groupCount, ...money };
  }
  return { ...keyFieldsOf(groupBy, change, context), label: labelOf(groupBy, change, context), status: change.status, ...money };
}

function percentOf(tenths: number | null): string | null {
  if (tenths === null) {
    return null;
  }
  return toPercent(tenths);
}
