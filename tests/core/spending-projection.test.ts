import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PlanGroup } from "../../src/core/instalment-grouping.ts";
import type { RecurringPayment } from "../../src/core/recurring-payments.ts";
import {
  median,
  nextInstalment,
  projectMonth,
  scheduledIds,
  scheduledUpcoming,
  variableRest,
} from "../../src/core/spending-projection.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { derived } from "../fakes/transaction-builder.ts";

const TODAY = "2026-12-15";

function instalment(id: string, localDate: string, number: number, amountCents = -10_000): DerivedTransaction {
  return derived({ id, localDate, amountCents, instalmentNumber: number, instalmentTotal: 10, descriptionNorm: "LOJA X", accountType: "CREDIT", accountId: "card-1" });
}

function plan(...rows: readonly DerivedTransaction[]): PlanGroup {
  const [first, ...rest] = rows.map((row) => ({ row, number: row.instalmentNumber ?? 0, total: row.instalmentTotal ?? 0 }));
  assert.ok(first !== undefined);
  return [first, ...rest];
}

function recurrence(fields: Partial<RecurringPayment> = {}): RecurringPayment {
  return {
    key: "STREAMING",
    name: "STREAMING",
    cadence: "monthly",
    status: "active",
    currency: "BRL",
    typicalAmountCents: -3_990,
    latestAmountCents: -3_990,
    previousAmountCents: null,
    lastDate: "2026-11-10",
    nextExpectedDate: "2026-12-10",
    occurrences: 6,
    transactionIds: ["s-nov", "s-oct"],
    accountIds: ["card-1"],
    category: null,
    ...fields,
  };
}

describe("scheduledIds", () => {
  it("holds rows with an instalment counter and occurrences of active debit recurrences only", () => {
    const rows = [
      instalment("inst", "2026-11-20", 4),
      derived({ id: "s-nov", amountCents: -3_990 }),
      derived({ id: "salary", amountCents: 500_000 }),
      derived({ id: "one-off", amountCents: -1_000 }),
    ];
    const recurrences = [
      recurrence(),
      recurrence({ key: "OLD", status: "inactive", transactionIds: ["one-off"] }),
      recurrence({ key: "SALARY", latestAmountCents: 500_000, transactionIds: ["salary"] }),
    ];
    assert.deepEqual([...scheduledIds(rows, recurrences)].sort(), ["inst", "s-nov", "s-oct"]);
  });
});

describe("variableRest", () => {
  const rows = [
    derived({ id: "d11", localDate: "2026-11-11", amountCents: -1_000 }),
    derived({ id: "d12", localDate: "2026-11-12", amountCents: -2_000 }),
    derived({ id: "d30", localDate: "2026-11-30", amountCents: -4_000 }),
    derived({ id: "refund", localDate: "2026-11-25", amountCents: 3_000 }),
    derived({ id: "sched", localDate: "2026-11-20", amountCents: -8_000 }),
  ];
  const november = { month: "2026-11", rows };

  it("sums what was spent after the cut-off day, leaving out scheduled rows and never netting refunds", () => {
    assert.equal(variableRest(november, 11, new Set(["sched"]), TODAY), 6_000);
  });

  it("takes the whole month for cut-off day 0", () => {
    assert.equal(variableRest(november, 0, new Set(["sched"]), TODAY), 7_000);
  });

  it("is zero when the cut-off day is past the month's last day", () => {
    assert.equal(variableRest(november, 31, new Set(), TODAY), 0);
  });
});

describe("median", () => {
  const cases: readonly (readonly [readonly number[], number])[] = [
    [[3_100], 3_100],
    [[4_000, 1_000, 2_000], 2_000],
    [[1_000, 2_000, 3_100, 4_000], 2_550],
    [[1, 2], 2],
    [[0, 0, 0], 0],
  ];
  for (const [values, expected] of cases) {
    it(`of ${JSON.stringify(values)} is ${String(expected)}`, () => {
      assert.equal(median(values), expected);
    });
  }
});

describe("nextInstalment", () => {
  it("expects the next one on the same day a month later, clamped to the month's end", () => {
    assert.deepEqual(nextInstalment(plan(instalment("a", "2025-12-31", 1), instalment("b", "2026-01-31", 2)), TODAY), {
      expectedOn: "2026-02-28",
      amountCents: -10_000,
      description: "LOJA X 03/10",
    });
  });

  it("reads the latest posted row, not one dated after today", () => {
    assert.equal(nextInstalment(plan(instalment("a", "2026-11-20", 4), instalment("b", "2026-12-20", 5)), TODAY)?.description, "LOJA X 05/10");
  });

  it("expects nothing after the last instalment", () => {
    assert.equal(nextInstalment(plan(instalment("a", "2026-11-20", 10)), TODAY), null);
  });
});

describe("scheduledUpcoming", () => {
  const base = { month: "2026-12", cutoff: "2026-12-13", today: TODAY };

  it("projects the next instalment of a plan whose latest row belongs to the group", () => {
    const items = scheduledUpcoming({ ...base, plans: [plan(instalment("a", "2026-10-20", 3), instalment("b", "2026-11-20", 4))], recurrences: [], groupIds: new Set(["b"]) });
    assert.deepEqual(items, [{ source: "instalment", description: "LOJA X 05/10", amountCents: -10_000, expectedOn: "2026-12-20", late: false }]);
  });

  it("uses a cached instalment dated later this month instead of projecting a duplicate", () => {
    const future = instalment("c", "2026-12-18", 5, -10_100);
    const items = scheduledUpcoming({ ...base, plans: [plan(instalment("b", "2026-11-20", 4), future)], recurrences: [], groupIds: new Set(["b", "c"]) });
    assert.deepEqual(items, [{ source: "instalment", description: "LOJA X 05/10", amountCents: -10_100, expectedOn: "2026-12-18", late: false }]);
  });

  it("expects nothing more from a plan whose instalment already posted this month", () => {
    const items = scheduledUpcoming({ ...base, plans: [plan(instalment("b", "2026-11-20", 4), instalment("c", "2026-12-05", 5))], recurrences: [], groupIds: new Set(["b", "c"]) });
    assert.deepEqual(items, []);
  });

  it("ignores plans and recurrences outside the group, and inactive recurrences", () => {
    const items = scheduledUpcoming({
      ...base,
      plans: [plan(instalment("b", "2026-11-20", 4))],
      recurrences: [recurrence({ status: "inactive", nextExpectedDate: null })],
      groupIds: new Set(["s-nov"]),
    });
    assert.deepEqual(items, []);
  });

  it("marks a recurring charge late once its date is on or before the cut-off, and sorts by date", () => {
    const items = scheduledUpcoming({
      ...base,
      plans: [plan(instalment("a", "2026-10-20", 3), instalment("b", "2026-11-20", 4))],
      recurrences: [recurrence({ nextExpectedDate: "2026-12-13" })],
      groupIds: new Set(["b", "s-nov"]),
    });
    assert.deepEqual(items.map(({ source, expectedOn, late }) => ({ source, expectedOn, late })), [
      { source: "recurring", expectedOn: "2026-12-13", late: true },
      { source: "instalment", expectedOn: "2026-12-20", late: false },
    ]);
    assert.equal(items[0]?.description, "STREAMING");
  });

  it("expects nothing from a recurrence that already charged this month", () => {
    const items = scheduledUpcoming({ ...base, plans: [], recurrences: [recurrence({ lastDate: "2026-12-10", nextExpectedDate: "2027-01-10", transactionIds: ["s-dec"] })], groupIds: new Set(["s-dec"]) });
    assert.deepEqual(items, []);
  });
});

describe("projectMonth", () => {
  const scheduled = [{ source: "recurring" as const, description: "STREAMING", amountCents: -3_990, expectedOn: "2026-12-10", late: true }];

  it("adds the scheduled items to what was spent, then the median, smallest and largest usual rest", () => {
    assert.deepEqual(projectMonth({ month: "2026-12", spentCents: 10_000, scheduled, history: [1_000, 2_000, 3_100, 4_000], cutoff: "2026-12-13", stale: [] }), {
      available: true,
      cutoff: "2026-12-13",
      monthsUsed: 4,
      scheduled,
      committedCents: 13_990,
      rest: { medianCents: 2_550, minCents: 1_000, maxCents: 4_000 },
      expectedCents: 16_540,
      minCents: 14_990,
      maxCents: 17_990,
      stale: [],
    });
  });

  it("is unavailable with fewer than three covered months, and still says what is committed", () => {
    assert.deepEqual(projectMonth({ month: "2026-12", spentCents: 10_000, scheduled, history: [1_000, 2_000], cutoff: "2026-12-13", stale: [] }), {
      available: false,
      reason: "only 2 fully covered months before 2026-12 (needs 3)",
      scheduled,
      committedCents: 13_990,
    });
    const one = projectMonth({ month: "2026-12", spentCents: 0, scheduled: [], history: [5], cutoff: "2026-12-13", stale: [] });
    assert.ok(!one.available);
    assert.match(one.reason, /^only 1 fully covered month before 2026-12/u);
  });
});
