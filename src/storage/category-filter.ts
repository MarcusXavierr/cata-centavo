import { isCategoryId } from "../core/category.ts";
import type { CategoryFilterValue } from "../core/contracts.ts";
import { DERIVED_CATEGORY, DERIVED_LEAF } from "./category-sql.ts";

/**
 * The `categories` filter as a SQL condition over the derived columns. It runs
 * outside the CTE, because it compares derived values, and before `ORDER BY`
 * and `LIMIT`, so paging stays in SQL.
 *
 * A group keeps the fast path, a comparison against the derived category. An
 * id below a group matches the winning branch's leaf when that leaf is the id
 * or anything under it, through the `category_ancestors` closure. `"none"` is
 * the rows nothing categorized. The clauses are OR-ed.
 */
export function categoryCondition(categories: readonly CategoryFilterValue[]): { readonly sql: string; readonly parameters: readonly string[] } {
  // Stryker disable next-line ConditionalExpression,BlockStatement: an empty category filter must remain an explicit no-match query.
  if (categories.length === 0) {
    return { sql: "1 = 0", parameters: [] };
  }
  const ids = categories.filter((value) => value !== "none");
  // Stryker disable next-line MethodExpression: the clauses are OR-ed, and a sub id can never equal a derived group.
  const groups = ids.filter((id) => isCategoryId(id));
  // Stryker disable next-line MethodExpression: the clauses are OR-ed, and a leaf under a group only wins with that group, so the group clause already matches it.
  const below = ids.filter((id) => !isCategoryId(id));

  const clauses: string[] = [];
  // Stryker disable next-line ConditionalExpression,EqualityOperator: SQLite reads an empty IN list as false; the guard keeps the SQL explicit.
  if (groups.length > 0) {
    clauses.push(`${DERIVED_CATEGORY} IN (${placeholders(groups.length)})`);
  }
  // Stryker disable next-line ConditionalExpression,EqualityOperator: see above.
  if (below.length > 0) {
    clauses.push(`${DERIVED_LEAF} IN (SELECT id FROM category_ancestors WHERE ancestor_id IN (${placeholders(below.length)}))`);
  }
  if (ids.length !== categories.length) {
    clauses.push(`${DERIVED_CATEGORY} IS NULL`);
  }
  return { sql: `(${clauses.join(" OR ")})`, parameters: [...groups, ...below] };
}

function placeholders(n: number): string {
  return Array(n).fill("?").join(", ");
}
