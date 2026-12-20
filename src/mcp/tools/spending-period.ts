import { z } from "zod";

import { ACCOUNT_TYPES, type Account } from "../../core/account.ts";
import type { CountedTransaction, GroupBy } from "../../core/aggregate.ts";
import { attributeToBills, type CardCycles, type CardWindow } from "../../core/bill-attribution.ts";
import { billPaymentWindow, markBillPayments } from "../../core/bill-payment.ts";
import { isWholeMonthRange } from "../../core/calendar.ts";
import { markNamedCards, type NamedCard } from "../../core/cards.ts";
import type { ClosingDay, ClosingDayStore, TransactionFilter } from "../../core/contracts.ts";
import type { SubcategoryGap } from "../../core/subcategory-coverage.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import { readSubcategoryGaps } from "./subcategory-gaps.ts";
import { toTransactionFilter, type TransactionFilterInput } from "./transaction-input.ts";

export const CARDS_BY = { bill: "bill", date: "date" } as const;

export type CardsBy = (typeof CARDS_BY)[keyof typeof CARDS_BY];

/** Whether card rows count by the bill they landed on or by their own date. Absent means by bill. */
export const cardsByInput = z.enum([CARDS_BY.bill, CARDS_BY.date]).optional();

const NOT_WHOLE_MONTHS = "Card purchases were counted by date: bill attribution needs whole calendar months, from the 1st to the month's last day.";

type Range = { readonly startDate: string; readonly endDate: string };

/** One range's rows, and how its card rows were counted. */
export type SpendingPeriod = Range & {
  readonly rows: readonly CountedTransaction[];
  /** The mode actually applied. */
  readonly cardsBy: CardsBy;
  /** Why bill mode was asked for and not applied. */
  readonly cardsByNote: string | null;
  /** Empty unless the applied mode is bill. */
  readonly cards: readonly CardWindow[];
  /** The `withoutSubcategory` report; `null` when the request neither filters nor groups by a subcategory. */
  readonly gaps: readonly SubcategoryGap[] | null;
};

export type CycleLoadOptions = {
  readonly cardsBy: CardsBy | undefined;
  readonly ranges: readonly Range[];
  readonly input: Pick<TransactionFilterInput, "accountType" | "accountSubtype">;
  readonly accounts: readonly Account[];
  readonly reader: Pick<TransactionReader, "bills">;
  readonly closingDays: Pick<ClosingDayStore, "list"> | null | undefined;
};

/**
 * The card cycles a read in bill mode needs, or null in date mode, from the
 * bills the walk cached for each card the filters can reach (ADR-0022). A card
 * whose bills were never saved falls back to its stored closing day.
 */
export function loadCycles(options: CycleLoadOptions): readonly CardCycles[] | null {
  if (options.cardsBy === CARDS_BY.date) {
    return null;
  }
  if (!options.ranges.some((range) => isWholeMonthRange(range.startDate, range.endDate))) {
    return [];
  }
  const cards = cardsInScope(options.accounts, options.input);
  if (cards.length === 0) {
    return [];
  }
  const storedClosingDays = options.closingDays?.list() ?? [];
  return cards.map((card) => {
    const { storedDay, balanceDueDate } = cycleBoundaries(card, storedClosingDays);
    return { accountId: card.id, bills: options.reader.bills(card.id) ?? [], storedClosingDay: storedDay, balanceDueDate };
  });
}

function cardsInScope(accounts: readonly Account[], input: CycleLoadOptions["input"]): readonly Account[] {
  return accounts.filter((account) => account.type === ACCOUNT_TYPES.credit
    && (input.accountType === undefined || input.accountType === account.type)
    && (input.accountSubtype === undefined || input.accountSubtype === account.subtype));
}

export type SpendingPeriodOptions = {
  readonly reader: PeriodReader;
  readonly input: TransactionFilterInput;
  readonly accounts: readonly Account[];
  /** Null when the requested mode is date. */
  readonly cycles: readonly CardCycles[] | null;
  readonly today: string;
  /** The axis the caller groups by; only `"subcategory"` changes anything here (the lower-bound report). */
  readonly groupBy?: GroupBy | undefined;
  /**
   * The cards the user named, stamped on their rows as `namedCard`. Only the
   * card axis reads the stamp, so a read that never groups by card leaves
   * this out (ADR-0023).
   */
  readonly namedCards?: readonly NamedCard[] | undefined;
};

/**
 * The rows one range spends, read the same way by every tool that totals
 * spending, so `compareSpending` cannot drift from `summarizeTransactions`
 * (ADR-0006). In bill mode a card's rows are read whatever their date and
 * placed on the bill they landed on (ADR-0010). The subcategory lower bound
 * (ADR-0011) goes through the same read, so its rows are counted by bill or by
 * date exactly like the totals it qualifies. Both reads come back with the
 * sides of a card bill payment stamped (ADR-0018), and with the user's named
 * card on each row it covers (ADR-0023).
 */
export function readSpendingPeriod(options: SpendingPeriodOptions): SpendingPeriod {
  const { reader, input, accounts, today } = options;
  const range = { startDate: input.startDate, endDate: input.endDate };
  const counting = countingOf(range, options.cycles);
  const read = (filter: TransactionFilter): PeriodRead => {
    const period = readRows({ reader, filter, cycles: counting.cycles, range, today });
    return { ...period, rows: markNamedCards(withBillPayments({ reader, accounts, rows: period.rows, today }), options.namedCards ?? []) };
  };
  const filter = toTransactionFilter(input, accounts);
  const { rows, cards } = read(filter);
  const gaps = readSubcategoryGaps({ reader: { query: (gapFilter) => read(gapFilter).rows }, filter, rows, groupBy: options.groupBy, today });
  return { ...range, rows, cardsBy: counting.cardsBy, cardsByNote: counting.cardsByNote, cards, gaps };
}

/** What reading a period needs from the cache: the rows, and the payments the cards' bills list. */
export type PeriodReader = Pick<TransactionReader, "query" | "billPayments">;

export type BillPaymentOptions<Row extends CountedTransaction> = {
  readonly reader: PeriodReader;
  readonly accounts: readonly Account[];
  readonly rows: readonly Row[];
  readonly today: string;
};

/**
 * Stamps `billPayment` on the rows that pay, or are paid by, a connected card
 * (ADR-0018), and on a card credit the card's cached bill lists as a payment
 * (ADR-0022). The candidates come from their own read over every checking
 * account and card, ignoring the request's filters, because a summary of the
 * checking account alone must still see the card's credit to know the debit
 * was a bill payment. The listed payments are read over the same window and
 * every card, so the stamp never depends on how card rows are counted.
 */
export function withBillPayments<Row extends CountedTransaction>(options: BillPaymentOptions<Row>): readonly Row[] {
  const { reader, accounts, rows, today } = options;
  const window = billPaymentWindow(rows);
  if (window === null) {
    return rows;
  }
  const accountIds = accounts.filter((account) => PAYMENT_ACCOUNT_TYPES.has(account.type)).map((account) => account.id);
  const candidates = reader.query({ accountIds, from: window.from, to: window.to });
  const cardIds = accounts.filter((account) => account.type === ACCOUNT_TYPES.credit).map((account) => account.id);
  const listed = reader.billPayments({ accountIds: cardIds, from: window.from, to: window.to });
  return markBillPayments(rows, candidates, listed, today);
}

/** The accounts a bill payment moves between: a checking account and a card. */
const PAYMENT_ACCOUNT_TYPES: ReadonlySet<string> = new Set([ACCOUNT_TYPES.bank, ACCOUNT_TYPES.credit]);

type Counting = {
  readonly cardsBy: CardsBy;
  readonly cardsByNote: string | null;
  /** Null when card rows count by their own date. */
  readonly cycles: readonly CardCycles[] | null;
};

function countingOf(range: Range, cycles: readonly CardCycles[] | null): Counting {
  if (cycles === null) {
    return { cardsBy: CARDS_BY.date, cardsByNote: null, cycles: null };
  }
  if (!isWholeMonthRange(range.startDate, range.endDate)) {
    return { cardsBy: CARDS_BY.date, cardsByNote: NOT_WHOLE_MONTHS, cycles: null };
  }
  return { cardsBy: CARDS_BY.bill, cardsByNote: null, cycles };
}

type PeriodRead = { readonly rows: readonly CountedTransaction[]; readonly cards: readonly CardWindow[] };

type ReadRowsOptions = {
  readonly reader: PeriodReader;
  readonly filter: TransactionFilter;
  readonly cycles: readonly CardCycles[] | null;
  readonly range: Range;
  readonly today: string;
};

function readRows(options: ReadRowsOptions): PeriodRead {
  const { reader, filter, cycles, range, today } = options;
  if (cycles === null) {
    return { rows: reader.query(filter), cards: [] };
  }
  return attributeToBills({ rows: reader.query(withUndatedCards(filter, cycles)), cards: cycles, ...range, today });
}

function withUndatedCards(filter: TransactionFilter, cycles: readonly CardCycles[]): TransactionFilter {
  if (cycles.length === 0) {
    return filter;
  }
  return { ...filter, undatedAccountIds: cycles.map(({ accountId }) => accountId) };
}

type CycleBoundaries = {
  readonly storedDay: number | null;
  readonly balanceDueDate: string | null;
};

/**
 * The two nullable edges `identifyOpenCycle` reads for a card: the closing day
 * the caller stored for it, and the bank's own due date for the open balance
 * reduced to the plain `YYYY-MM-DD` day the cycle logic compares against.
 * Either is absent whenever nothing was stored and the bank published nothing.
 */
export function cycleBoundaries(account: Account, closingDays: readonly ClosingDay[]): CycleBoundaries {
  const storedDay = closingDays.find((entry) => entry.accountId === account.id)?.day ?? null;
  const balanceDueDate = account.credit?.balanceDueDate?.toISOString().slice(0, 10) ?? null;
  return { storedDay, balanceDueDate };
}
