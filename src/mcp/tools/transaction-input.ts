import { z } from "zod";

import type { Account } from "../../core/account.ts";
import { isCategoryFilterValue } from "../../core/taxonomy.ts";
import type { TransactionFilter } from "../../core/contracts.ts";
import { parseSearch } from "../../core/transaction-search.ts";
import { normalizeMatch, type RawTransactionMatch } from "../../core/transaction-match.ts";
import { matchInput } from "./match-input.ts";

const dateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "must be YYYY-MM-DD");
const categoryInput = z.string().refine(isCategoryFilterValue, 'must be a category id from the tree, or "none" for uncategorized');
const searchInput = z.string().refine(
  (value) => parseSearch(value) !== null,
  "must contain a word or a CPF/CNPJ once accents, case and legal suffixes like LTDA are set aside",
);

/** The filters both transaction tools accept, declared once so neither can forget one. */
export const transactionFilterFields = z.object({
  startDate: dateInput,
  endDate: dateInput,
  categories: z.array(categoryInput).optional(),
  minAmountCents: z.number().int().optional(),
  maxAmountCents: z.number().int().optional(),
  accountType: z.enum(["BANK", "CREDIT", "INVESTMENT", "LOAN"]).optional(),
  accountSubtype: z.string().min(1).optional(),
  search: searchInput.optional(),
  match: matchInput.optional(),
  group: z.string().min(1).optional(),
});

/** One date range on its own, checked the same way as the top-level one, so an error names the period it came from. */
export const periodInput = z.object({ startDate: dateInput, endDate: dateInput }).superRefine(validateRange);

/** The parsed filters; `match` also takes a saved group's match, already normalized and read-only. */
export type TransactionFilterInput = Omit<z.infer<typeof transactionFilterFields>, "match"> & {
  readonly match?: RawTransactionMatch | undefined;
};

export const listTransactionsInput = transactionFilterFields.extend({
  limit: z.number().int().min(1).max(100),
  cursor: z.string().optional(),
}).superRefine(validateRange);

export type ListTransactionsInput = z.infer<typeof listTransactionsInput>;

export function validateRange(input: { readonly startDate: string; readonly endDate: string }, context: z.RefinementCtx): void {
  if (input.endDate < input.startDate) {
    context.addIssue({ code: "custom", path: ["endDate"], message: "must not be before startDate" });
  }
}

export function validationMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) {
    return "Invalid transaction filters.";
  }
  return `Invalid transaction filters: ${issue.path.join(".") || "input"} ${issue.message}.`;
}

export function toTransactionFilter(input: TransactionFilterInput, accounts: readonly Account[]): TransactionFilter {
  let filter: TransactionFilter = {
    accountIds: accounts.map((account) => account.id),
    from: input.startDate,
    to: input.endDate,
  };
  if (input.categories !== undefined) {
    filter = { ...filter, categories: input.categories };
  }
  if (input.minAmountCents !== undefined) {
    filter = { ...filter, minAmountCents: input.minAmountCents };
  }
  if (input.maxAmountCents !== undefined) {
    filter = { ...filter, maxAmountCents: input.maxAmountCents };
  }
  return withMatch(withSearch(withAccountFilters(filter, input), input.search), input.match);
}

function withAccountFilters(filter: TransactionFilter, input: TransactionFilterInput): TransactionFilter {
  let result = filter;
  if (input.accountType !== undefined) {
    result = { ...result, accountType: input.accountType };
  }
  if (input.accountSubtype !== undefined) {
    result = { ...result, accountSubtype: input.accountSubtype };
  }
  return result;
}

/** The boundary refused any term `parseSearch` cannot read, so a `null` here means no search was given. */
function withSearch(filter: TransactionFilter, raw: string | undefined): TransactionFilter {
  const search = parseSearch(raw ?? "");
  if (search === null) {
    return filter;
  }
  return { ...filter, search };
}

/** The match in its canonical form, so SQL, the cursor fingerprint and a stored group all see one spelling. */
function withMatch(filter: TransactionFilter, match: TransactionFilterInput["match"]): TransactionFilter {
  if (match === undefined) {
    return filter;
  }
  return { ...filter, match: normalizeMatch(match) };
}
