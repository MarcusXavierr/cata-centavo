import type { CountedTransaction } from "./aggregate.ts";
import { identifyOpenCycle, newestBill, ClosingDateSource, type Bill } from "./bill.ts";
import { addDays, addMonths, calendarParts, dayInMonth, nextDayOfMonth } from "./calendar.ts";
import type { DerivedTransaction } from "./transaction.ts";

/** What one card's bills are placed by: its published bills and the local fallbacks `identifyOpenCycle` reads. */
export type CardCycles = {
  readonly accountId: string;
  readonly bills: readonly Bill[];
  readonly storedClosingDay: number | null;
  /** `YYYY-MM-DD`. */
  readonly balanceDueDate: string | null;
};

/** The bill cycles a card's counted rows came from, as one span of days. */
export type CardWindow = {
  readonly accountId: string;
  /** The first day of the earliest cycle counted, or null when a closing date cannot be placed. */
  readonly from: string | null;
  /** The closing date of the latest cycle counted, or null when a closing date cannot be placed. */
  readonly to: string | null;
  /** The card's open cycle falls in the period, so its bill is still filling. */
  readonly partial: boolean;
  /** The open cycle's closing date, set only when `partial` and known. */
  readonly closesOn: string | null;
};

export type BillAttribution = {
  /** Card rows counted under a bill carry its month as `billMonth`. */
  readonly rows: readonly CountedTransaction[];
  readonly cards: readonly CardWindow[];
};

export type AttributionInput = {
  readonly rows: readonly DerivedTransaction[];
  readonly cards: readonly CardCycles[];
  /** A range of whole calendar months; the caller checks that. */
  readonly startDate: string;
  readonly endDate: string;
  readonly today: string;
};

/** The last closing day that still names the month before: a cycle closing on the 15th has most of its days there. */
const LAST_DAY_OF_PREVIOUS_MONTH_CYCLE = 15;

type OpenCycleView = {
  readonly spentMonth: string;
  readonly closesOn: string | null;
};

type Bounds = {
  readonly startDate: string;
  readonly endDate: string;
  readonly startMonth: string;
  readonly endMonth: string;
  readonly today: string;
};

/** Whether the range keeps a card row, and the bill month it counted under: none for a row dated after today. */
type Placement = {
  readonly kept: boolean;
  readonly spentMonth: string | null;
};

type CardContext = {
  readonly cycles: CardCycles;
  readonly billsById: ReadonlyMap<string, Bill>;
  readonly open: OpenCycleView | null;
  readonly closingDay: number | null;
};

/**
 * The month a bill closing on `closingDate` is named after: the month holding
 * most of its cycle. Closing on the 16th or later, that is the closing month;
 * on the 15th or earlier, the month before it.
 */
export function spentMonthOfClosing(closingDate: string): string {
  const month = monthOf(closingDate);
  if (calendarParts(closingDate).day > LAST_DAY_OF_PREVIOUS_MONTH_CYCLE) {
    return month;
  }
  return addMonths(month, -1);
}

/** The month a bill is named after: by its closing date, or the month before its due month when it has none. */
export function spentMonthOfBill(bill: Bill): string {
  if (bill.closingDate !== null) {
    return spentMonthOfClosing(bill.closingDate);
  }
  return addMonths(monthOf(bill.dueDate), -1);
}

/**
 * Keeps the card rows whose bill is named after a month in the range, and
 * every other account's row as it came. A card row dated after `today` is not
 * on any bill yet, so it stays where its date puts it. A row is placed by its
 * own bill when getBills still returns it, by the open cycle when it has no
 * bill, by the card's closing day when its bill is too old to be returned, and
 * by its own month when none of those is known.
 */
export function attributeToBills(input: AttributionInput): BillAttribution {
  const { startDate, endDate, today } = input;
  const bounds = { startDate, endDate, startMonth: monthOf(startDate), endMonth: monthOf(endDate), today };
  const contexts = new Map(input.cards.map((cycles) => [cycles.accountId, contextOf(cycles, today)]));
  const billMonthsByCard = new Map<string, Set<string>>();
  const rows: CountedTransaction[] = [];

  for (const row of input.rows) {
    const context = contexts.get(row.accountId);
    if (context === undefined) {
      rows.push(row);
      continue;
    }
    const placement = placeCardRow(row, context, bounds);
    if (placement.kept) {
      rows.push(withBillMonth(row, placement.spentMonth));
      recordKeptRow(billMonthsByCard, row.accountId, placement.spentMonth);
    }
  }

  const cards = [...contexts.values()]
    .flatMap((context) => windowOf(context, billMonthsByCard.get(context.cycles.accountId), bounds))
    .sort((left, right) => left.accountId.localeCompare(right.accountId));
  return { rows, cards };
}

function withBillMonth(row: DerivedTransaction, spentMonth: string | null): CountedTransaction {
  if (spentMonth === null) {
    return row;
  }
  return { ...row, billMonth: spentMonth };
}

function placeCardRow(row: DerivedTransaction, context: CardContext, bounds: Bounds): Placement {
  if (row.localDate > bounds.today) {
    return { kept: row.localDate >= bounds.startDate && row.localDate <= bounds.endDate, spentMonth: null };
  }
  const spentMonth = spentMonthOfRow(row, context);
  return { kept: inMonths(spentMonth, bounds), spentMonth };
}

function inMonths(month: string, bounds: Bounds): boolean {
  return month >= bounds.startMonth && month <= bounds.endMonth;
}

/**
 * Registers the card as having kept a row, and the bill month the row counted
 * under. A card whose set stays empty kept only rows dated after today.
 */
function recordKeptRow(billMonthsByCard: Map<string, Set<string>>, accountId: string, spentMonth: string | null): void {
  const months = billMonthsByCard.get(accountId) ?? new Set<string>();
  if (spentMonth !== null) {
    months.add(spentMonth);
  }
  billMonthsByCard.set(accountId, months);
}

function contextOf(cycles: CardCycles, today: string): CardContext {
  return {
    cycles,
    billsById: new Map(cycles.bills.map((bill) => [bill.id, bill])),
    open: openCycleOf(cycles, today),
    closingDay: closingDayOf(cycles),
  };
}

function spentMonthOfRow(row: DerivedTransaction, context: CardContext): string {
  if (row.billId === null) {
    return context.open?.spentMonth ?? monthOf(row.localDate);
  }
  const bill = context.billsById.get(row.billId);
  if (bill !== undefined) {
    return spentMonthOfBill(bill);
  }
  // Stryker disable next-line ConditionalExpression: a null closing day coerces to day 0, which places the row in its own month anyway.
  if (context.closingDay !== null) {
    return spentMonthOfClosing(nextDayOfMonth(row.localDate, context.closingDay));
  }
  return monthOf(row.localDate);
}

/** The card's open cycle, named the same way a published bill is. */
function openCycleOf(cycles: CardCycles, today: string): OpenCycleView | null {
  const cycle = identifyOpenCycle(cycles.bills, cycles.storedClosingDay, cycles.balanceDueDate, today);
  if (cycle === null) {
    return null;
  }
  const closesOn = openClosingDate(cycles, cycle.source, today);
  if (closesOn === null) {
    return { spentMonth: addMonths(cycle.openCycle, -1), closesOn: null };
  }
  return { spentMonth: spentMonthOfClosing(closesOn), closesOn };
}

function openClosingDate(cycles: CardCycles, source: ClosingDateSource, today: string): string | null {
  const newest = newestBill(cycles.bills);
  if (newest === null) {
    if (cycles.storedClosingDay === null) {
      return null;
    }
    return nextDayOfMonth(today, cycles.storedClosingDay);
  }
  if (newest.closingDate === null) {
    return null;
  }
  if (source === ClosingDateSource.openBill) {
    return newest.closingDate;
  }
  return dayInMonth(addMonths(monthOf(newest.closingDate), 1), calendarParts(newest.closingDate).day);
}

/** The newest published closing day, else the one stored locally. */
function closingDayOf(cycles: CardCycles): number | null {
  const closingDate = newestBill(cycles.bills.filter((bill) => bill.closingDate !== null))?.closingDate ?? null;
  if (closingDate === null) {
    return cycles.storedClosingDay;
  }
  return calendarParts(closingDate).day;
}

/** A card is listed when it kept a row or its open cycle falls in the range. */
function windowOf(context: CardContext, billMonths: ReadonlySet<string> | undefined, bounds: Bounds): readonly CardWindow[] {
  const open = openInRange(context.open, bounds);
  if (billMonths === undefined && open === null) {
    return [];
  }
  const spentMonths = new Set(billMonths);
  if (open !== null) {
    spentMonths.add(open.spentMonth);
  }
  const span = spanOf(context, [...spentMonths].sort());
  return [{ accountId: context.cycles.accountId, ...span, partial: open !== null, closesOn: open?.closesOn ?? null }];
}

function openInRange(open: OpenCycleView | null, bounds: Bounds): OpenCycleView | null {
  if (open === null || !inMonths(open.spentMonth, bounds)) {
    return null;
  }
  return open;
}

/**
 * Without a closing day no bill of the card has a closing date and none is
 * stored, so no edge of the window can be placed.
 */
function spanOf(context: CardContext, spentMonths: readonly string[]): { readonly from: string | null; readonly to: string | null } {
  const last = spentMonths.at(-1);
  const closingDay = context.closingDay;
  if (last === undefined || closingDay === null) {
    return { from: null, to: null };
  }
  const first = spentMonths[0] ?? last;
  const previousClosing = closingOfMonth(context.cycles.bills, addMonths(first, -1), closingDay);
  return { from: addDays(previousClosing, 1), to: closingOfMonth(context.cycles.bills, last, closingDay) };
}

/**
 * The closing date of the bill named after `month`: published, else placed by
 * the closing day. The open cycle's own closing date is placed the same way, so
 * it needs no branch of its own.
 */
function closingOfMonth(bills: readonly Bill[], month: string, closingDay: number): string {
  return publishedClosing(bills, month) ?? placedClosing(month, closingDay);
}

/** The latest published closing date among the bills named after `month`; drifting closing dates can name two. */
function publishedClosing(bills: readonly Bill[], month: string): string | null {
  const closingDates = bills.flatMap(({ closingDate }) => {
    if (closingDate === null || spentMonthOfClosing(closingDate) !== month) {
      return [];
    }
    return [closingDate];
  });
  return closingDates.sort().reverse()[0] ?? null;
}

/** Where a closing day puts the bill named after `month`: in that month from the 16th on, in the next one before. */
function placedClosing(month: string, closingDay: number): string {
  if (closingDay > LAST_DAY_OF_PREVIOUS_MONTH_CYCLE) {
    return dayInMonth(month, closingDay);
  }
  return dayInMonth(addMonths(month, 1), closingDay);
}

function monthOf(date: string): string {
  return date.slice(0, 7);
}
