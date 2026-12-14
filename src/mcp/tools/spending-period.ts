import { z } from "zod";

import { ACCOUNT_TYPES, type Account } from "../../core/account.ts";
import type { CountedTransaction } from "../../core/aggregate.ts";
import { attributeToBills, type CardCycles, type CardWindow } from "../../core/bill-attribution.ts";
import { isWholeMonthRange } from "../../core/calendar.ts";
import type { Bank, ClosingDay, ClosingDayStore, TransactionFilter } from "../../core/contracts.ts";
import type { TransactionReader } from "../../core/transactions.ts";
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
};

export type CycleLoadOptions = {
  readonly cardsBy: CardsBy | undefined;
  readonly ranges: readonly Range[];
  readonly input: Pick<TransactionFilterInput, "accountType" | "accountSubtype">;
  readonly accounts: readonly Account[];
  readonly bank: Pick<Bank, "getBills">;
  readonly closingDays: Pick<ClosingDayStore, "list"> | null | undefined;
};

/**
 * The card cycles a read in bill mode needs, or null in date mode. The bank is
 * asked once per card the filters can reach, and not at all when no range is
 * made of whole months, because none of them could use the answer.
 */
export async function loadCycles(options: CycleLoadOptions): Promise<readonly CardCycles[] | null> {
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
  return Promise.all(cards.map(async (card) => {
    const { storedDay, balanceDueDate } = cycleBoundaries(card, storedClosingDays);
    return { accountId: card.id, bills: await options.bank.getBills(card), storedClosingDay: storedDay, balanceDueDate };
  }));
}

function cardsInScope(accounts: readonly Account[], input: CycleLoadOptions["input"]): readonly Account[] {
  return accounts.filter((account) => account.type === ACCOUNT_TYPES.credit
    && (input.accountType === undefined || input.accountType === account.type)
    && (input.accountSubtype === undefined || input.accountSubtype === account.subtype));
}

export type SpendingPeriodOptions = {
  readonly reader: Pick<TransactionReader, "query">;
  readonly input: TransactionFilterInput;
  readonly accounts: readonly Account[];
  /** Null when the requested mode is date. */
  readonly cycles: readonly CardCycles[] | null;
  readonly today: string;
};

/**
 * The rows one range spends, read the same way by every tool that totals
 * spending, so `compareSpending` cannot drift from `summarizeTransactions`
 * (ADR-0006). In bill mode a card's rows are read whatever their date and
 * placed on the bill they landed on (ADR-0010).
 */
export function readSpendingPeriod(options: SpendingPeriodOptions): SpendingPeriod {
  const { reader, input, accounts, cycles, today } = options;
  const range = { startDate: input.startDate, endDate: input.endDate };
  const filter = toTransactionFilter(input, accounts);
  if (cycles === null) {
    return { ...range, rows: reader.query(filter), cardsBy: CARDS_BY.date, cardsByNote: null, cards: [] };
  }
  if (!isWholeMonthRange(range.startDate, range.endDate)) {
    return { ...range, rows: reader.query(filter), cardsBy: CARDS_BY.date, cardsByNote: NOT_WHOLE_MONTHS, cards: [] };
  }
  const attributed = attributeToBills({ rows: reader.query(withUndatedCards(filter, cycles)), cards: cycles, ...range, today });
  return { ...range, rows: attributed.rows, cardsBy: CARDS_BY.bill, cardsByNote: null, cards: attributed.cards };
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
