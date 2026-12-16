import type { GroupBy } from "../../core/aggregate.ts";
import type { TransactionFilter } from "../../core/contracts.ts";
import { coverageGroups, subcategoryGaps, type SubcategoryGap } from "../../core/subcategory-coverage.ts";
import type { DerivedTransaction } from "../../core/transaction.ts";
import type { TransactionReader } from "../../core/transactions.ts";

export type SubcategoryGapsOptions = {
  readonly reader: Pick<TransactionReader, "query">;
  /** The request's own filter, before any page size or cursor: the coverage is never paged. */
  readonly filter: TransactionFilter;
  /** The rows that filter already returned. */
  readonly rows: readonly DerivedTransaction[];
  readonly groupBy: GroupBy | undefined;
  readonly today: string;
};

/**
 * The `withoutSubcategory` report for one request, or `null` when it does not
 * apply: the request neither filters by an id below a group nor groups by
 * subcategory.
 *
 * A subcategory filter cannot match its group's rows without a subcategory, so
 * those are asked for separately, with the same filter on the parent groups and
 * no page. Grouping by subcategory already has them in `rows`. The two sets
 * cannot overlap, so they are simply added together.
 */
export function readSubcategoryGaps(options: SubcategoryGapsOptions): readonly SubcategoryGap[] | null {
  const groups = coverageGroups(options.filter.categories);
  const grouped = options.groupBy === "subcategory";
  if (groups.length === 0 && !grouped) {
    return null;
  }
  // Stryker disable next-line ArrayDeclaration: subcategoryGaps keeps only categorized rows without a subcategory, so a stray element drops out like nothing at all.
  const inspected: DerivedTransaction[] = [];
  if (grouped) {
    inspected.push(...options.rows);
  }
  if (groups.length > 0) {
    inspected.push(...options.reader.query({ ...options.filter, categories: groups }));
  }
  return subcategoryGaps(inspected, options.today);
}
