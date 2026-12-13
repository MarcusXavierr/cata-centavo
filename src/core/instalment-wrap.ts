import type { DerivedTransaction } from "./transaction.ts";

/**
 * Ids of instalment rows dated after the same account and raw description had
 * already completed a counter: a perpetual charge billed as instalments, such
 * as an annual fee split 1/12..12/12 and then started again at 1/12.
 *
 * Rows may arrive in any order. The key is the raw description because
 * `descriptionNorm` strips the `n/m` marker.
 *
 * This has a designed false positive: if two separate instalment purchases
 * share a description and the first one completed, the second one is flagged
 * too. The feed has no plan identifier that can separate them.
 */
export function wrappedInstalmentRowIds(rows: readonly DerivedTransaction[]): ReadonlySet<string> {
  const firstCompleted = firstCompletionDates(rows);
  const wrapped = new Set<string>();
  for (const row of rows) {
    const completedDate = firstCompleted.get(instalmentFamily(row));
    // Stryker disable next-line ConditionalExpression: `undefined < date` is already false; the check narrows the type.
    if (completedDate !== undefined && completedDate < row.localDate) {
      wrapped.add(row.id);
    }
  }
  return wrapped;
}

function firstCompletionDates(rows: readonly DerivedTransaction[]): ReadonlyMap<string, string> {
  const dates = new Map<string, string>();
  for (const row of rows) {
    if (!isCompletedInstalment(row)) {
      continue;
    }
    const family = instalmentFamily(row);
    const current = dates.get(family);
    // Stryker disable next-line EqualityOperator: on an equal date `<=` stores the same value.
    if (current === undefined || row.localDate < current) {
      dates.set(family, row.localDate);
    }
  }
  return dates;
}

/** Rows of one instalment counter: same account, same raw description. */
export function instalmentFamily(row: DerivedTransaction): string {
  return `${row.accountId}|${row.description}`;
}

function isCompletedInstalment(row: DerivedTransaction): boolean {
  return row.instalmentNumber !== null && row.instalmentNumber === row.instalmentTotal;
}
