import { categoryById } from "../../core/category.ts";
import type { SubcategoryGap } from "../../core/subcategory-coverage.ts";
import { isTaxonomyId, taxonomyLabel, type TaxonomyId } from "../../core/taxonomy.ts";
import { toDecimal } from "../format.ts";

/** A subcategory as the agent reads it: the id plus its label in both languages. */
export type SubcategoryField = {
  readonly id: TaxonomyId;
  readonly label: { readonly pt: string; readonly en: string };
};

/**
 * The `subcategory` of a row, or `null` when it has none, which `prune()` then
 * drops from the wire: an absent key means no subcategory (ADR-0011).
 */
export function subcategoryField(id: TaxonomyId | null): SubcategoryField | null {
  if (id === null) {
    return null;
  }
  return { id, label: taxonomyLabel(id) };
}

/**
 * The label of a `groupBy: "subcategory"` key. A group id is the bucket for
 * that group's rows without a subcategory, so it says so; a null key is the
 * uncategorized rows, as on the category axis.
 */
export function subcategoryLabel(group: { readonly key: string | null }): string {
  if (group.key === null) {
    return "Uncategorized";
  }
  const category = categoryById(group.key);
  if (category !== undefined) {
    return `${category.pt} (sem subcategoria)`;
  }
  if (!isTaxonomyId(group.key)) {
    throw new Error(`subcategory ${group.key} is not in the category tree`);
  }
  return taxonomyLabel(group.key).pt;
}

/**
 * The `withoutSubcategory` list with money, for `summarizeTransactions` and
 * each `compareSpending` period, or `null` (pruned) when the request did not
 * ask about subcategories. An empty list stays on the wire: it says the
 * subcategory figures are complete.
 */
export function spentGapsField(gaps: readonly SubcategoryGap[] | null): readonly unknown[] | null {
  if (gaps === null) {
    return null;
  }
  return gaps.map((gap) => ({ ...gapIdentity(gap), spent: toDecimal(gap.spentCents) }));
}

/** The same list for `listTransactions`, which carries no money: only the count. */
export function countGapsField(gaps: readonly SubcategoryGap[] | null): readonly unknown[] | null {
  if (gaps === null) {
    return null;
  }
  return gaps.map((gap) => gapIdentity(gap));
}

function gapIdentity(gap: SubcategoryGap): { readonly category: string; readonly label: string; readonly count: number } {
  // Stryker disable next-line OptionalChaining: a gap's category is a `CategoryId`, so the lookup never misses.
  return { category: gap.category, label: String(categoryById(gap.category)?.pt), count: gap.count };
}
