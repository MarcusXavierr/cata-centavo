import assert from "node:assert/strict";
import { test } from "node:test";

import { addDays, addMonths, isWholeMonthRange, previewMonths } from "../../src/core/calendar.ts";

const WHOLE_MONTH_RANGES: readonly { readonly name: string; readonly start: string; readonly end: string; readonly expected: boolean }[] = [
  { name: "one 31-day month", start: "2026-10-01", end: "2026-10-31", expected: true },
  { name: "one 30-day month", start: "2026-11-01", end: "2026-11-30", expected: true },
  { name: "a 30-day month cut a day short", start: "2026-11-01", end: "2026-11-29", expected: false },
  { name: "a leap February", start: "2028-02-01", end: "2028-02-29", expected: true },
  { name: "a common February ends on the 28th", start: "2026-02-01", end: "2026-02-28", expected: true },
  { name: "the 28th does not end a leap February", start: "2028-02-01", end: "2028-02-28", expected: false },
  { name: "a 30-day month in a leap year", start: "2028-04-01", end: "2028-04-30", expected: true },
  { name: "a century year is not leap", start: "2100-02-01", end: "2100-02-28", expected: true },
  { name: "a year divisible by 400 is leap", start: "2000-02-01", end: "2000-02-29", expected: true },
  { name: "several months across a year end", start: "2026-11-01", end: "2027-01-31", expected: true },
  { name: "a mid-month start", start: "2026-11-02", end: "2026-11-30", expected: false },
  { name: "an end before the start", start: "2026-12-01", end: "2026-11-30", expected: false },
];

test("isWholeMonthRange", async (t) => {
  for (const { name, start, end, expected } of WHOLE_MONTH_RANGES) {
    await t.test(name, () => {
      assert.equal(isWholeMonthRange(start, end), expected);
    });
  }
});

const MONTH_STEPS: readonly { readonly month: string; readonly delta: number; readonly expected: string }[] = [
  { month: "2026-11", delta: 1, expected: "2026-12" },
  { month: "2026-12", delta: 1, expected: "2027-01" },
  { month: "2027-01", delta: -1, expected: "2026-12" },
  { month: "2026-03", delta: -14, expected: "2025-01" },
  { month: "2026-06", delta: 0, expected: "2026-06" },
];

test("addMonths", async (t) => {
  for (const { month, delta, expected } of MONTH_STEPS) {
    await t.test(`${month} ${delta} → ${expected}`, () => {
      assert.equal(addMonths(month, delta), expected);
    });
  }
});

const DAY_STEPS: readonly { readonly date: string; readonly delta: number; readonly expected: string }[] = [
  { date: "2026-11-08", delta: 1, expected: "2026-11-09" },
  { date: "2026-12-31", delta: 1, expected: "2027-01-01" },
  { date: "2028-03-01", delta: -1, expected: "2028-02-29" },
];

test("addDays", async (t) => {
  for (const { date, delta, expected } of DAY_STEPS) {
    await t.test(`${date} ${delta} → ${expected}`, () => {
      assert.equal(addDays(date, delta), expected);
    });
  }
});

test("previewMonths gives the six full months before today's, then today's marked partial", () => {
  assert.deepEqual(previewMonths("2026-12-20"), [
    { month: "2026-06", startDate: "2026-06-01", endDate: "2026-06-30", partial: false },
    { month: "2026-07", startDate: "2026-07-01", endDate: "2026-07-31", partial: false },
    { month: "2026-08", startDate: "2026-08-01", endDate: "2026-08-31", partial: false },
    { month: "2026-09", startDate: "2026-09-01", endDate: "2026-09-30", partial: false },
    { month: "2026-10", startDate: "2026-10-01", endDate: "2026-10-31", partial: false },
    { month: "2026-11", startDate: "2026-11-01", endDate: "2026-11-30", partial: false },
    { month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-31", partial: true },
  ]);
});

test("previewMonths rolls back into the previous year and ends a leap February on the 29th", () => {
  const months = previewMonths("2028-02-01");
  assert.deepEqual(months.map((month) => month.month), ["2027-08", "2027-09", "2027-10", "2027-11", "2027-12", "2028-01", "2028-02"]);
  assert.deepEqual(months.at(-1), { month: "2028-02", startDate: "2028-02-01", endDate: "2028-02-29", partial: true });
});
