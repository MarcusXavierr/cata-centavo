import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  byThisDay,
  bySeverity,
  largestRow,
  limitStatus,
  overlapWith,
  percentTenths,
  spendingGroupNameKey,
  vsAverage,
  type SeverityKey,
} from "../../src/core/spending-groups.ts";
import { derived } from "../fakes/transaction-builder.ts";

describe("spendingGroupNameKey", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["Délivery  Já", "delivery ja"],
    ["  UBER e 99 ", "uber e 99"],
    ["Carro", "carro"],
    ["délivery ", "delivery"],
  ];
  for (const [name, key] of cases) {
    it(`folds ${JSON.stringify(name)} to ${JSON.stringify(key)}`, () => {
      assert.equal(spendingGroupNameKey(name), key);
    });
  }
});

describe("overlapWith", () => {
  const spent = new Map([["a", 1_000], ["b", 2_000], ["c", 3_000], ["d", 4_000], ["e", 500]]);
  const delivery = { id: "grp_1", name: "Delivery", ids: ["a", "b", "c", "x"] };
  const food = { id: "grp_2", name: "Food", ids: ["a", "b", "c", "d"] };

  it("names the group sharing more than half of the new rows, with what they spent", () => {
    assert.deepEqual(overlapWith(["a", "b", "c", "e"], [delivery], spent), {
      id: "grp_1",
      name: "Delivery",
      sharedRows: 3,
      newRows: 4,
      sharedSpentCents: 6_000,
    });
  });

  it("ignores a group sharing exactly half", () => {
    assert.equal(overlapWith(["a", "b", "d", "e"], [{ ...delivery, ids: ["a", "b"] }], spent), null);
  });

  it("picks the group sharing the most", () => {
    assert.equal(overlapWith(["a", "b", "c", "d"], [delivery, food], spent)?.name, "Food");
  });

  it("finds nothing when the new match catches no row", () => {
    assert.equal(overlapWith([], [delivery], spent), null);
  });
});

describe("percentTenths", () => {
  const cases: readonly (readonly [number, number, number | null])[] = [
    [254, 300, 847],
    [1, 3, 333],
    [2, 3, 667],
    [-254, 300, -847],
    [5, 1_000, 5],
    [0, 300, 0],
    [10, 0, null],
  ];
  for (const [part, whole, tenths] of cases) {
    it(`${String(part)} of ${String(whole)} is ${String(tenths)} tenths`, () => {
      assert.equal(percentTenths(part, whole), tenths);
    });
  }
});

describe("limitStatus", () => {
  const cases: readonly (readonly [string, number, number, ReturnType<typeof limitStatus>])[] = [
    ["79.9% is ok", 7_990, 10_000, { usedTenths: 799, remainingCents: 2_010, status: "ok" }],
    ["80.0% is approaching", 8_000, 10_000, { usedTenths: 800, remainingCents: 2_000, status: "approaching" }],
    ["exactly the limit is approaching", 10_000, 10_000, { usedTenths: 1_000, remainingCents: 0, status: "approaching" }],
    ["one cent over is over, with a negative remainder", 10_001, 10_000, { usedTenths: 1_000, remainingCents: -1, status: "over" }],
    ["nothing spent is ok", 0, 10_000, { usedTenths: 0, remainingCents: 10_000, status: "ok" }],
  ];
  for (const [name, spent, limit, expected] of cases) {
    it(name, () => {
      assert.deepEqual(limitStatus(spent, limit), expected);
    });
  }
});

describe("bySeverity", () => {
  const key = (nameKey: string, fields: Partial<SeverityKey> = {}): SeverityKey => ({ nameKey, spentCents: 0, limit: null, problem: false, ...fields });
  it("puts over, then approaching, then ok, then no limit, then problems", () => {
    const groups = [
      key("z-broken", { problem: true }),
      key("a-broken", { problem: true }),
      key("no-limit-small", { spentCents: 100 }),
      key("no-limit-big", { spentCents: 900 }),
      key("ok", { limit: limitStatus(100, 1_000) }),
      key("approaching-90", { limit: limitStatus(900, 1_000) }),
      key("approaching-85", { limit: limitStatus(850, 1_000) }),
      key("over", { limit: limitStatus(1_001, 1_000) }),
      key("approaching-85-b", { limit: limitStatus(850, 1_000) }),
    ];
    assert.deepEqual([...groups].sort(bySeverity).map(({ nameKey }) => nameKey), [
      "over",
      "approaching-90",
      "approaching-85",
      "approaching-85-b",
      "ok",
      "no-limit-big",
      "no-limit-small",
      "a-broken",
      "z-broken",
    ]);
  });
});

describe("largestRow", () => {
  it("picks the largest spent row, with its share of the month's spending", () => {
    const rows = [
      derived({ id: "small", localDate: "2026-12-02", amountCents: -1_000 }),
      derived({ id: "big", localDate: "2026-12-03", amountCents: -3_000 }),
      derived({ id: "refund", localDate: "2026-12-04", amountCents: 5_000 }),
      derived({ id: "future", localDate: "2026-12-20", amountCents: -9_000 }),
    ];
    const largest = largestRow(rows, "2026-12-15");
    assert.equal(largest?.row.id, "big");
    assert.equal(largest?.spentCents, 3_000);
    assert.equal(largest?.shareTenths, 750);
  });

  it("finds nothing when nothing was spent", () => {
    assert.equal(largestRow([derived({ amountCents: 1_000 })], "2026-12-15"), null);
  });
});

describe("byThisDay", () => {
  it("sums each month up to the same day, clamped to the month's last day, next to the month's total", () => {
    const months = [
      { month: "2026-11", rows: [derived({ id: "n1", localDate: "2026-11-10", amountCents: -1_000 }), derived({ id: "n2", localDate: "2026-11-30", amountCents: -500 })] },
      { month: "2026-02", rows: [derived({ id: "f1", localDate: "2026-02-28", amountCents: -700 })] },
    ];
    assert.deepEqual(byThisDay(months, 31, "2026-12-31"), [
      { month: "2026-11", spentCents: 1_500, monthTotalCents: 1_500 },
      { month: "2026-02", spentCents: 700, monthTotalCents: 700 },
    ]);
    assert.deepEqual(byThisDay(months, 15, "2026-12-15")[0], { month: "2026-11", spentCents: 1_000, monthTotalCents: 1_500 });
  });
});

describe("vsAverage", () => {
  it("compares with the average of the usable previous months, rounded half up", () => {
    assert.deepEqual(vsAverage(15_000, [10_000, 10_001, 9_000]), { previousMonths: 3, averageCents: 9_667, changeTenths: 552 });
    assert.deepEqual(vsAverage(5_000, [10_000]), { previousMonths: 1, averageCents: 10_000, changeTenths: -500 });
  });

  it("has no percent against an average of zero, and nothing without a usable month", () => {
    assert.deepEqual(vsAverage(5_000, [0, 0]), { previousMonths: 2, averageCents: 0, changeTenths: null });
    assert.equal(vsAverage(5_000, []), null);
  });
});
