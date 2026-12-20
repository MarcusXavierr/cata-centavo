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
import { nameKey } from "../../core/name-key.ts";
import { normalizeMatch, type RawTransactionMatch, type TransactionMatch } from "../../core/transaction-match.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import { matchInput } from "./match-input.ts";
import { CARDS_BY, readSpendingPeriod, type CardsBy } from "./spending-period.ts";
import { unknownMatchAccount, unknownMatchCard, type KnownCards } from "./transaction-guards.ts";

export type SavedMatch =
  | { readonly ok: true; readonly match: TransactionMatch }
  | { readonly ok: false; readonly problem: string };

/** What a saved match is checked against: the connected accounts when loaded (`null` skips them), and the saved cards. */
export type MatchContext = { readonly accounts: readonly Account[] | null; readonly cards: KnownCards };

/**
 * A stored match checked against today's grammar and regex policy, the
 * user's saved cards (ADR-0023) and, when `accounts` is given, the connected
 * accounts (ADR-0019). The stored JSON is data: nothing about it is trusted
 * because it was valid when saved.
 */
export function savedMatch(stored: Pick<StoredSpendingGroup, "matchJson">, context: MatchContext): SavedMatch {
  const parsed = matchInput.safeParse(JSON.parse(stored.matchJson));
  if (!parsed.success) {
    return { ok: false, problem: issueProblem(parsed.error) };
  }
  const match = normalizeMatch(parsed.data);
  const unknown = unknownAccountOf(match, context.accounts) ?? unknownMatchCard(match, context.cards);
  if (unknown !== null) {
    return { ok: false, problem: unknown };
  }
  return { ok: true, match };
}

function unknownAccountOf(match: TransactionMatch, accounts: readonly Account[] | null): string | null {
  if (accounts === null) {
    return null;
  }
  return unknownMatchAccount(match, accounts);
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
 * the one its status reports (ADR-0019). A card the match names that is no
 * longer saved refuses the group by name; the connected accounts are checked
 * afterwards by the guards every match goes through. A tool without
 * `cardsBy` never reads the default it gets.
 */
export function resolveGroupFilter<Input extends GroupFilterInput>(store: SpendingGroupStore | null | undefined, cards: KnownCards, input: Input): GroupFilter<Input> {
  if (input.group === undefined) {
    return { ok: true, input };
  }
  if (input.match !== undefined) {
    return { ok: false, message: "Pass either `group` or `match`, not both." };
  }
  const found = findGroup(store, cards, input.group);
  if (!found.ok) {
    return found;
  }
  return { ok: true, input: { ...input, match: found.match, cardsBy: input.cardsBy ?? CARDS_BY.date } };
}

type FoundGroup = { readonly ok: true; readonly match: TransactionMatch } | { readonly ok: false; readonly message: string };

function findGroup(store: SpendingGroupStore | null | undefined, cards: KnownCards, name: string): FoundGroup {
  if (store === null || store === undefined) {
    return { ok: false, message: "Spending group storage is unavailable." };
  }
  const stored = store.byNameKey(nameKey(name));
  if (stored === null) {
    return { ok: false, message: unknownGroup(store, name) };
  }
  const saved = savedMatch(stored, { accounts: null, cards });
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
