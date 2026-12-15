import { taxonomyLabel, type TaxonomyId } from "../../core/taxonomy.ts";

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
