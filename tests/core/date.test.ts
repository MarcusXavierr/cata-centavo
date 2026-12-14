import assert from "node:assert/strict";
import { test } from "node:test";

import { daysBetween, localDayOf, todayIn } from "../../src/core/date.ts";
import { fixedClock } from "../fakes/fixed-clock.ts";

const CASES: readonly { readonly name: string; readonly instant: string; readonly expected: string }[] = [
  { name: "Brazilian midnight rendered as UTC keeps its own day", instant: "2026-06-20T03:00:00.000Z", expected: "2026-06-20" },
  { name: "a late evening purchase stays in the month it was made", instant: "2026-07-01T01:00:00.000Z", expected: "2026-06-30" },
  { name: "UTC midnight belongs to the previous Brazilian day", instant: "2026-06-01T00:00:00.000Z", expected: "2026-05-31" },
  { name: "midday is unambiguous", instant: "2026-06-15T15:00:00.000Z", expected: "2026-06-15" },
];

test("localDayOf", async (t) => {
  for (const { name, instant, expected } of CASES) {
    await t.test(name, () => {
      assert.equal(localDayOf(instant), expected);
    });
  }
});

test("localDayOf refuses a value that is not a date", () => {
  assert.throws(() => localDayOf("not-a-date"), /not-a-date/u);
});

test("todayIn reads the clock, not the system time", () => {
  const clock = fixedClock(new Date("2026-07-01T01:00:00.000Z"));

  assert.equal(todayIn(clock), "2026-06-30");
});

const DAY_GAPS: readonly { readonly name: string; readonly from: string; readonly to: string; readonly expected: number }[] = [
  { name: "the same day is zero days apart", from: "2026-10-01", to: "2026-10-01", expected: 0 },
  { name: "February in a common year", from: "2026-02-01", to: "2026-02-28", expected: 27 },
  { name: "across a year end", from: "2026-12-30", to: "2027-01-02", expected: 3 },
  { name: "across a leap day", from: "2028-02-28", to: "2028-03-01", expected: 2 },
  { name: "backwards is negative", from: "2026-10-31", to: "2026-10-01", expected: -30 },
];

test("daysBetween", async (t) => {
  for (const { name, from, to, expected } of DAY_GAPS) {
    await t.test(name, () => {
      assert.equal(daysBetween(from, to), expected);
    });
  }
});
