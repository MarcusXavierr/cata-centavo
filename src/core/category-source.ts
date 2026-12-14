import type { CategoryId } from "./category.ts";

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

export type DerivedColumns = Readonly<Record<Branch, string | null>>;

export type ResolvedCategory = {
  readonly category: CategoryId | null;
  readonly categorySrc: CategorySource | null;
};

export function resolveCategory(columns: DerivedColumns): ResolvedCategory {
  for (const branch of BRANCHES) {
    const value = columns[branch];
    if (value !== null) {
      return { category: value as CategoryId, categorySrc: REPORTED[branch] };
    }
  }
  return { category: null, categorySrc: null };
}
