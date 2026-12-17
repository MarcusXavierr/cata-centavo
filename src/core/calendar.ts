/**
 * Imports nothing, on purpose: `bill.ts` uses it and `contracts.ts` imports
 * `bill.ts`, so a dependency here on `date.ts` (which imports `contracts.ts`)
 * would close a cycle.
 */

const MONTHS_PER_YEAR = 12;

/** The year, month and day of a `YYYY-MM-DD` string, as numbers. */
export function calendarParts(date: string): { readonly year: number; readonly month: number; readonly day: number } {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

/** The `YYYY-MM-DD` day `delta` days after `date` (before it when negative). */
export function addDays(date: string, delta: number): string {
  const { year, month, day } = calendarParts(date);
  return new Date(Date.UTC(year, month - 1, day + delta)).toISOString().slice(0, 10);
}

/** The `YYYY-MM` month `delta` months after `month` (before it when negative). */
export function addMonths(month: string, delta: number): string {
  const index = Number(month.slice(0, 4)) * MONTHS_PER_YEAR + Number(month.slice(5, 7)) - 1 + delta;
  const year = Math.floor(index / MONTHS_PER_YEAR);
  // Stryker disable next-line StringLiteral: every year a bank sends already has four digits; the padding keeps the format whole below year 1000.
  return `${String(year).padStart(4, "0")}-${String(index - year * MONTHS_PER_YEAR + 1).padStart(2, "0")}`;
}

/** `day` in `month` (`YYYY-MM`), clamped to the month's last day. */
export function dayInMonth(month: string, day: number): string {
  const { year, month: monthNumber } = calendarParts(`${month}-01`);
  return `${month}-${String(Math.min(day, daysInMonth(year, monthNumber))).padStart(2, "0")}`;
}

/**
 * The first date after `date` falling on `day` of its month, clamped to the
 * month's last day. With a card's closing day, that is the closing date of the
 * cycle `date` falls in: a purchase on the closing day itself goes to the next
 * cycle.
 */
export function nextDayOfMonth(date: string, day: number): string {
  const month = date.slice(0, 7);
  const sameMonth = dayInMonth(month, day);
  if (date >= sameMonth) {
    return dayInMonth(addMonths(month, 1), day);
  }
  return sameMonth;
}

/** Whether `startDate`..`endDate` is made of whole calendar months: from a 1st to the last day of a month. */
export function isWholeMonthRange(startDate: string, endDate: string): boolean {
  const end = calendarParts(endDate);
  // Stryker disable next-line EqualityOperator: a 1st and a month's last day are never the same day, so `<` and `<=` agree.
  return startDate.endsWith("-01") && end.day === daysInMonth(end.year, end.month) && startDate <= endDate;
}

const MONTH_LENGTHS: Readonly<Record<number, number>> = {
  1: 31,
  2: 28,
  3: 31,
  4: 30,
  5: 31,
  6: 30,
  7: 31,
  8: 31,
  9: 30,
  10: 31,
  11: 30,
  12: 31,
};

/** How many days a month has, `month` counted from 1. */
export function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) {
    return 29;
  }

  return MONTH_LENGTHS[month] ?? 31;
}

function isLeapYear(year: number): boolean {
  return year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
}

/** One whole calendar month; `partial` when it is the month still in progress. */
export type PreviewMonth = {
  readonly month: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly partial: boolean;
};

const PREVIEW_FULL_MONTHS = 6;

/**
 * The months a match preview reports: the six full months before `today`'s,
 * then `today`'s own, marked `partial`. Each covers the whole month, the
 * current one included, because bill attribution needs whole months.
 */
export function previewMonths(today: string): readonly PreviewMonth[] {
  const current = today.slice(0, 7);
  return Array.from({ length: PREVIEW_FULL_MONTHS + 1 }, (_unused, index) => {
    const month = addMonths(current, index - PREVIEW_FULL_MONTHS);
    return { month, startDate: `${month}-01`, endDate: dayInMonth(month, 31), partial: month === current };
  });
}
