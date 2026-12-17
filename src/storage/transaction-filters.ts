import type { TransactionFilter } from "../core/contracts.ts";
import type { Transaction } from "../core/transaction.ts";

/** The SQL conditions and parameters of one row filter. */
export type RowConditions = { readonly conditions: string[]; readonly parameters: Array<string | number> };

export function placeholders(n: number): string {
  return Array(n).fill("?").join(", ");
}

/**
 * The cheap filters, over the raw `transactions` columns (aliased `t`), in the
 * order their parameters bind. They run inside the CTE, before the derived
 * columns are computed.
 */
export function rowConditions(filter: TransactionFilter): RowConditions {
  const { conditions, parameters } = accountAndDateConditions(filter);
  addAmountFilters(conditions, parameters, filter.minAmountCents, filter.maxAmountCents);
  addAccountFilters(conditions, parameters, filter.accountType, filter.accountSubtype);
  addKeysetFilter(conditions, parameters, filter.after);
  addSearchFilter(conditions, parameters, filter.search);
  return { conditions, parameters };
}

/** An undated account is matched outright, so its rows come back whatever `from` and `to` say. */
function accountAndDateConditions(filter: TransactionFilter): RowConditions {
  // Stryker disable next-line ArrayDeclaration: SQLite reads an id list nothing matches the same as no list.
  const undated = filter.undatedAccountIds ?? [];
  let dates = "t.local_date >= ? AND t.local_date <= ?";
  // Stryker disable next-line ConditionalExpression,EqualityOperator: SQLite reads an empty IN list as false, so both forms match the same rows; this one keeps the SQL unchanged for callers with no undated account.
  if (undated.length > 0) {
    dates = `((${dates}) OR t.account_id IN (${placeholders(undated.length)}))`;
  }
  const conditions = [`t.account_id IN (${placeholders(filter.accountIds.length)})`, dates];
  return { conditions, parameters: [...filter.accountIds, filter.from, filter.to, ...undated] };
}

function addAmountFilters(
  conditions: string[],
  parameters: Array<string | number>,
  minAmountCents: number | undefined,
  maxAmountCents: number | undefined,
): void {
  if (minAmountCents !== undefined) {
    conditions.push("t.amount_cents >= ?");
    parameters.push(minAmountCents);
  }
  if (maxAmountCents !== undefined) {
    conditions.push("t.amount_cents <= ?");
    parameters.push(maxAmountCents);
  }
}

function addAccountFilters(
  conditions: string[],
  parameters: Array<string | number>,
  accountType: Transaction["accountType"] | undefined,
  accountSubtype: string | undefined,
): void {
  if (accountType !== undefined) {
    conditions.push("t.account_type = ?");
    parameters.push(accountType);
  }
  if (accountSubtype !== undefined) {
    conditions.push("t.account_subtype = ?");
    parameters.push(accountSubtype);
  }
}

function addKeysetFilter(
  conditions: string[],
  parameters: Array<string | number>,
  after: TransactionFilter["after"],
): void {
  if (after === undefined) {
    return;
  }
  conditions.push("(t.local_date, t.id) < (?, ?)");
  parameters.push(after.localDate, after.id);
}

/** `instr` rather than `LIKE`, so a `%` or `_` in the term is matched literally (ADR-0003). */
function addSearchFilter(
  conditions: string[],
  parameters: Array<string | number>,
  search: TransactionFilter["search"],
): void {
  if (search === undefined) {
    return;
  }
  if (search.kind === "document") {
    conditions.push("t.document = ?");
    parameters.push(search.document);
    return;
  }
  conditions.push("instr(t.description_norm, ?) > 0");
  parameters.push(search.term);
}
