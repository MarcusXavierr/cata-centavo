/**
 * The reads every spending-group tool shares: a saved match revalidated
 * against today's rules, and month totals read exactly the way
 * `summarizeTransactions` reads them by purchase date.
 */
import type { ZodError } from "zod";

import type { Account } from "../../core/account.ts";
import { aggregate, type Aggregate, type CountedTransaction } from "../../core/aggregate.ts";
import type { PreviewMonth } from "../../core/calendar.ts";
import type { SpendingGroupStore, StoredSpendingGroup } from "../../core/contracts.ts";
import { spendingGroupNameKey } from "../../core/spending-groups.ts";
import { normalizeMatch, type RawTransactionMatch, type TransactionMatch } from "../../core/transaction-match.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import { matchInput } from "./match-input.ts";
import { CARDS_BY, readSpendingPeriod, type CardsBy } from "./spending-period.ts";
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
  readonly reader: Pick<TransactionReader, "query" | "billPayments">;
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

/** The filter fields a `group` stands in for. */
export type GroupFilterInput = {
  readonly group?: string | undefined;
  readonly match?: RawTransactionMatch | undefined;
  readonly cardsBy?: CardsBy | undefined;
};

export type GroupFilter<Input> = { readonly ok: true; readonly input: Input } | { readonly ok: false; readonly message: string };

/**
 * Replaces `group` with the saved group's match, and makes card purchases
 * count by purchase date unless `cardsBy` was passed, so a group's total is
 * the one its status reports (ADR-0019). The connected accounts are checked
 * afterwards by the guards every match goes through. A tool without
 * `cardsBy` never reads the default it gets.
 */
export function resolveGroupFilter<Input extends GroupFilterInput>(store: SpendingGroupStore | null | undefined, input: Input): GroupFilter<Input> {
  if (input.group === undefined) {
    return { ok: true, input };
  }
  if (input.match !== undefined) {
    return { ok: false, message: "Pass either `group` or `match`, not both." };
  }
  const found = findGroup(store, input.group);
  if (!found.ok) {
    return found;
  }
  return { ok: true, input: { ...input, match: found.match, cardsBy: input.cardsBy ?? CARDS_BY.date } };
}

type FoundGroup = { readonly ok: true; readonly match: TransactionMatch } | { readonly ok: false; readonly message: string };

function findGroup(store: SpendingGroupStore | null | undefined, name: string): FoundGroup {
  if (store === null || store === undefined) {
    return { ok: false, message: "Spending group storage is unavailable." };
  }
  const stored = store.byNameKey(spendingGroupNameKey(name));
  if (stored === null) {
    return { ok: false, message: unknownGroup(store, name) };
  }
  const saved = savedMatch(stored, null);
  if (!saved.ok) {
    return { ok: false, message: `Spending group "${stored.name}" cannot be used: ${saved.problem}. Fix it with updateSpendingGroup.` };
  }
  return saved;
}

function unknownGroup(store: SpendingGroupStore, name: string): string {
  const names = store.list().map((group) => group.name);
  if (names.length === 0) {
    return `No spending group named "${name}"; none are saved.`;
  }
  return `No spending group named "${name}". Saved groups: ${names.join(", ")}.`;
}
