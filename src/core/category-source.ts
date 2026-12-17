import type { CategoryId } from "./category.ts";
import type { TaxonomyId } from "./taxonomy-tree.ts";

/**
 * The derivation, in precedence order. This array is the single source of
 * truth: `storage/category-sql.ts` generates the SQL `COALESCE` from it and
 * `resolveCategory` walks it, so the order and the reported provenance cannot
 * drift apart (design, "The derivation query").
 */
export const BRANCHES = ["override", "counterparty", "identity", "pluggy", "snapshot", "learned", "mcc"] as const;

/**
 * What the identity branch resolves to: Same person transfer. A row whose
 * counterparty is the user's own CPF moves money between their own accounts,
 * and `core/self-transfer.ts` already keeps this category out of `spent` and
 * `received` (ADR-0008).
 */
export const IDENTITY_CATEGORY = "04000000";

export type Branch = (typeof BRANCHES)[number];

/** What the user is told about where a category came from. */
export type CategorySource = "override" | "counterparty" | "identity" | "pluggy" | "learned" | "mcc";

/** A harvested Pluggy answer is still a Pluggy answer. */
const REPORTED: Readonly<Record<Branch, CategorySource>> = {
  override: "override",
  counterparty: "counterparty",
  identity: "identity",
  pluggy: "pluggy",
  snapshot: "pluggy",
  learned: "learned",
  mcc: "mcc",
};

/** The sources a user wrote: a correction of one row, or of every row of a counterparty. */
const MANUAL_SOURCES: ReadonlySet<CategorySource> = new Set<CategorySource>(["override", "counterparty"]);

/**
 * A correction the user made, by row or by counterparty, wins over anything
 * derived from the row itself, such as the savings-pot code or a match between
 * two rows.
 */
export function isManualCategory(row: Pick<ResolvedCategory, "categorySrc">): boolean {
  return row.categorySrc !== null && MANUAL_SOURCES.has(row.categorySrc);
}

/** What one branch knows about a row: its group, and the finest id below it when it knows one. */
export type BranchColumns = { readonly group: string | null; readonly leaf: string | null };

export type DerivedColumns = Readonly<Record<Branch, BranchColumns>>;

export type ResolvedCategory = {
  readonly category: CategoryId | null;
  readonly categorySrc: CategorySource | null;
  /** The winning branch's leaf when it sits below the group; `null` otherwise. */
  readonly subcategory: TaxonomyId | null;
};

/**
 * The first branch with a group decides the category, and the subcategory comes
 * from that same branch: a leaf another branch knows never leaks in.
 */
export function resolveCategory(columns: DerivedColumns): ResolvedCategory {
  for (const branch of BRANCHES) {
    const { group, leaf } = columns[branch];
    if (group !== null) {
      return { category: group as CategoryId, categorySrc: REPORTED[branch], subcategory: subcategoryOf(group, leaf) };
    }
  }
  return { category: null, categorySrc: null, subcategory: null };
}

function subcategoryOf(group: string, leaf: string | null): TaxonomyId | null {
  if (leaf === group) {
    return null;
  }
  return leaf as TaxonomyId | null;
}
