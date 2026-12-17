/**
 * The reads every spending-group tool shares: a saved match revalidated
 * against today's rules, and month totals read exactly the way
 * `summarizeTransactions` reads them by purchase date.
 */
import type { ZodError } from "zod";

import type { Account } from "../../core/account.ts";
import { aggregate, type Aggregate, type CountedTransaction } from "../../core/aggregate.ts";
import type { PreviewMonth } from "../../core/calendar.ts";
import type { StoredSpendingGroup } from "../../core/contracts.ts";
import { normalizeMatch, type TransactionMatch } from "../../core/transaction-match.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import { matchInput } from "./match-input.ts";
import { readSpendingPeriod } from "./spending-period.ts";
import { unknownMatchAccount } from "./transaction-guards.ts";

export type SavedMatch =
  | { readonly ok: true; readonly match: TransactionMatch }
  | { readonly ok: false; readonly problem: string };

/**
 * A stored match checked against today's grammar and regex policy, and, when
 * `accounts` is given, against the connected accounts (ADR-0019). The stored
 * JSON is data: nothing about it is trusted because it was valid when saved.
 */
export function savedMatch(stored: Pick<StoredSpendingGroup, "matchJson">, accounts: readonly Account[] | null): SavedMatch {
  const parsed = matchInput.safeParse(JSON.parse(stored.matchJson));
  if (!parsed.success) {
    return { ok: false, problem: issueProblem(parsed.error) };
  }
  const match = normalizeMatch(parsed.data);
  const unknown = unknownMatchAccount(match, accounts ?? []);
  if (accounts !== null && unknown !== null) {
    return { ok: false, problem: unknown };
  }
  return { ok: true, match };
}

/** The first issue as `match.<path> <message>`, the words the tools use when they refuse a `match`. */
function issueProblem(error: ZodError): string {
  const [issue] = error.issues;
  if (issue === undefined) {
    return "match is not a valid match";
  }
  return `${["match", ...issue.path].join(".")} ${issue.message}`;
}

export type MonthTotal = PreviewMonth & {
  readonly rows: readonly CountedTransaction[];
  readonly totals: Aggregate;
};

export type MonthTotalsOptions = {
  readonly reader: Pick<TransactionReader, "query">;
  readonly accounts: readonly Account[];
  readonly match: TransactionMatch;
  readonly months: readonly PreviewMonth[];
  readonly today: string;
};

/**
 * Each month read on its own through `readSpendingPeriod` with card purchases
 * by date, so every figure a group reports is the figure
 * `summarizeTransactions` gives for that month with the same match and
 * `cardsBy: "date"`, bill payments and money set aside included (ADR-0016,
 * ADR-0018).
 */
export function monthTotals(options: MonthTotalsOptions): readonly MonthTotal[] {
  const { reader, accounts, match, months, today } = options;
  return months.map((month) => {
    const period = readSpendingPeriod({ reader, input: { startDate: month.startDate, endDate: month.endDate, match }, accounts, cycles: null, today });
    return { ...month, rows: period.rows, totals: aggregate(period.rows, today) };
  });
}
