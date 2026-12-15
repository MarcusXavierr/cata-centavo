import { groupRows } from "./aggregate.ts";
import type { CategoryId } from "./category.ts";
import type { CategoryFilterValue } from "./contracts.ts";
import { topCategoryOf } from "./taxonomy.ts";
import type { DerivedTransaction } from "./transaction.ts";

/**
 * How far a subcategory total falls short: the rows of one group that carry no
 * subcategory, and what they spent. Pluggy leaves a share of every month at the
 * group level, so a total for `19010000` misses whatever ride-hailing sits there
 * (ADR-0011). Budgets (#45) read the same shape.
 */
export type SubcategoryGap = {
  readonly category: CategoryId;
  readonly count: number;
  readonly spentCents: number;
};

/**
 * The groups whose rows without a subcategory a `categories` filter cannot see:
 * the group of every id below a group, minus groups the filter already names
 * in full. Deduped, in first-seen order; `"none"` plays no part.
 */
export function coverageGroups(categories: readonly CategoryFilterValue[] | undefined): readonly CategoryId[] {
  if (categories === undefined) {
    return [];
  }
  const named = new Set<string>(categories);
  const groups = categories
    .map((value) => topCategoryOf(value))
    .filter((group): group is CategoryId => group !== null && !named.has(group));
  return [...new Set(groups)];
}

/**
 * Per group, the categorized rows that have no subcategory. `count` counts rows
 * the way a group's count does and `spentCents` follows ADR-0002's one rule, so
 * income, own transfers and future instalments are counted but spend nothing.
 * Ordered like the category axis; empty when every row has a subcategory.
 */
export function subcategoryGaps(rows: readonly DerivedTransaction[], today: string): readonly SubcategoryGap[] {
  const missing = rows.filter((row) => row.category !== null && row.subcategory === null);
  return groupRows(missing, today, "category").states.map((state) => ({
    category: state.key as CategoryId,
    count: state.rows.length,
    spentCents: state.spentCents,
  }));
}
