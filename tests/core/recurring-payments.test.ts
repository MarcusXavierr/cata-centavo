import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { detectRecurringPayments, type RecurringPayment } from "../../src/core/recurring-payments.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { derived } from "../fakes/transaction-builder.ts";

const CONNECTION = "conn-1";

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Dates `gap` days apart, starting at `start`. */
function spaced(start: string, gap: number, count: number): readonly string[] {
  return Array.from({ length: count }, (_, index) => addDays(start, gap * index));
}

type Charge = { readonly date: string; readonly cents: number };

function charges(dates: readonly string[], cents: number): readonly Charge[] {
  return dates.map((date) => ({ date, cents }));
}

function rowsOf(
  name: string,
  list: readonly Charge[],
  overrides: Partial<DerivedTransaction> = {},
): readonly DerivedTransaction[] {
  return list.map(({ date, cents }, index) => derived({
    id: `${name}-${String(index).padStart(2, "0")}`,
    connectionId: CONNECTION,
    localDate: date,
    amountCents: cents,
    description: name,
    descriptionNorm: name,
    ...overrides,
  }));
}

/** Detects with the connection's data running through `through`, or through the newest row. */
function detect(rows: readonly DerivedTransaction[], through?: string) {
  const newest = rows.map(({ localDate }) => localDate).sort().at(-1) ?? "2026-01-01";
  return detectRecurringPayments({ rows, dataThrough: new Map([[CONNECTION, through ?? newest]]) });
}

function only(rows: readonly DerivedTransaction[], through?: string): RecurringPayment | undefined {
  const { debits, credits } = detect(rows, through);
  const all = [...debits, ...credits];
  assert.ok(all.length <= 1, `expected at most one recurrence, got ${all.length}`);
  return all[0];
}

describe("detectRecurringPayments", () => {
  describe("cadence bands and minimum occurrences", () => {
    const cases: readonly {
      readonly name: string;
      readonly gap: number;
      readonly count: number;
      readonly cadence: string | null;
    }[] = [
      { name: "monthly below the band", gap: 24, count: 3, cadence: null },
      { name: "monthly at the lower edge", gap: 25, count: 3, cadence: "monthly" },
      { name: "monthly at the upper edge", gap: 35, count: 3, cadence: "monthly" },
      { name: "monthly above the band", gap: 36, count: 3, cadence: null },
      { name: "weekly below the band", gap: 5, count: 4, cadence: null },
      { name: "weekly at the lower edge", gap: 6, count: 4, cadence: "weekly" },
      { name: "weekly at the upper edge", gap: 8, count: 4, cadence: "weekly" },
      { name: "weekly above the band", gap: 9, count: 4, cadence: null },
      { name: "yearly below the band", gap: 349, count: 2, cadence: null },
      { name: "yearly at the lower edge", gap: 350, count: 2, cadence: "yearly" },
      { name: "yearly at the upper edge", gap: 380, count: 2, cadence: "yearly" },
      { name: "yearly above the band", gap: 381, count: 2, cadence: null },
      { name: "monthly with two charges", gap: 30, count: 2, cadence: null },
      { name: "monthly with three charges", gap: 30, count: 3, cadence: "monthly" },
      { name: "weekly with three charges", gap: 7, count: 3, cadence: null },
      { name: "weekly with four charges", gap: 7, count: 4, cadence: "weekly" },
      { name: "yearly with one charge", gap: 365, count: 1, cadence: null },
      { name: "yearly with two charges", gap: 365, count: 2, cadence: "yearly" },
    ];
    for (const { name, gap, count, cadence } of cases) {
      it(name, () => {
        const found = only(rowsOf("SERVICE", charges(spaced("2026-01-05", gap, count), -1_000)));
        assert.equal(found?.cadence ?? null, cadence);
        if (found !== undefined) {
          assert.equal(found.occurrences, count);
        }
      });
    }
  });

  describe("activity against the connection's data", () => {
    const cases: readonly {
      readonly name: string;
      readonly gap: number;
      readonly count: number;
      readonly lag: number;
      readonly status: string;
    }[] = [
      { name: "monthly 45 days behind is active", gap: 30, count: 3, lag: 45, status: "active" },
      { name: "monthly 46 days behind is inactive", gap: 30, count: 3, lag: 46, status: "inactive" },
      { name: "weekly 10 days behind is active", gap: 7, count: 4, lag: 10, status: "active" },
      { name: "weekly 11 days behind is inactive", gap: 7, count: 4, lag: 11, status: "inactive" },
      { name: "yearly 547 days behind is active", gap: 365, count: 2, lag: 547, status: "active" },
      { name: "yearly 548 days behind is inactive", gap: 365, count: 2, lag: 548, status: "inactive" },
    ];
    for (const { name, gap, count, lag, status } of cases) {
      it(name, () => {
        const dates = spaced("2026-01-05", gap, count);
        const last = dates.at(-1) ?? "";
        const found = only(rowsOf("SERVICE", charges(dates, -1_000)), addDays(last, lag));
        assert.equal(found?.status, status);
      });
    }

    it("gives an inactive recurrence no next expected date", () => {
      const found = only(rowsOf("SERVICE", charges(spaced("2026-01-05", 30, 3), -1_000)), "2026-12-01");
      assert.equal(found?.nextExpectedDate, null);
    });
  });

  describe("next expected date", () => {
    const cases: readonly { readonly name: string; readonly dates: readonly string[]; readonly next: string }[] = [
      { name: "monthly keeps the day of month", dates: ["2026-01-05", "2026-02-05", "2026-03-05"], next: "2026-04-05" },
      { name: "monthly clamps to a short February", dates: ["2026-11-30", "2026-12-31", "2027-01-31"], next: "2027-02-28" },
      { name: "monthly clamps to a leap February", dates: ["2027-11-30", "2027-12-31", "2028-01-31"], next: "2028-02-29" },
      { name: "monthly rolls into the next year", dates: ["2026-10-10", "2026-11-10", "2026-12-10"], next: "2027-01-10" },
      { name: "weekly adds seven days", dates: spaced("2026-03-02", 7, 4), next: "2026-03-30" },
      { name: "yearly adds a year", dates: ["2025-03-10", "2026-03-10"], next: "2027-03-10" },
      { name: "yearly from a leap day lands on February 28", dates: ["2027-02-28", "2028-02-29"], next: "2029-02-28" },
    ];
    for (const { name, dates, next } of cases) {
      it(name, () => {
        assert.equal(only(rowsOf("SERVICE", charges(dates, -1_000)))?.nextExpectedDate, next);
      });
    }
  });

  describe("amounts", () => {
    const monthly = spaced("2026-01-05", 30, 8);
    const cases: readonly {
      readonly name: string;
      readonly list: readonly Charge[];
      readonly expected: Pick<RecurringPayment, "typicalAmountCents" | "latestAmountCents" | "previousAmountCents" | "occurrences">;
    }[] = [
      {
        name: "a stable series has no previous amount",
        list: charges(monthly.slice(0, 4), -2_190),
        expected: { typicalAmountCents: -2_190, latestAmountCents: -2_190, previousAmountCents: null, occurrences: 4 },
      },
      {
        name: "a price change that repeats reports the previous amount",
        list: [...charges(monthly.slice(0, 4), -2_190), ...charges(monthly.slice(4, 6), -2_390)],
        expected: { typicalAmountCents: -2_190, latestAmountCents: -2_390, previousAmountCents: -2_190, occurrences: 6 },
      },
      {
        name: "a single trailing new price stays a one-off",
        list: [...charges(monthly.slice(0, 4), -2_190), ...charges(monthly.slice(4, 5), -2_390)],
        expected: { typicalAmountCents: -2_190, latestAmountCents: -2_190, previousAmountCents: null, occurrences: 4 },
      },
      {
        name: "a one-off in the middle is dropped and the runs around it merge",
        list: [
          ...charges(monthly.slice(0, 2), -2_190),
          { date: addDays(monthly[1] ?? "", 10), cents: -9_990 },
          ...charges(monthly.slice(2, 4), -2_190),
        ],
        expected: { typicalAmountCents: -2_190, latestAmountCents: -2_190, previousAmountCents: null, occurrences: 4 },
      },
      {
        name: "the previous amount is the run just before the latest",
        list: [
          ...charges(monthly.slice(0, 2), -1_000),
          ...charges(monthly.slice(2, 4), -2_000),
          ...charges(monthly.slice(4, 6), -3_000),
        ],
        expected: { typicalAmountCents: -3_000, latestAmountCents: -3_000, previousAmountCents: -2_000, occurrences: 6 },
      },
      {
        name: "the typical amount is the most frequent one",
        list: [...charges(monthly.slice(0, 3), -1_000), ...charges(monthly.slice(3, 5), -2_000)],
        expected: { typicalAmountCents: -1_000, latestAmountCents: -2_000, previousAmountCents: -1_000, occurrences: 5 },
      },
      {
        name: "a tie for the typical amount goes to the most recent",
        list: [...charges(monthly.slice(0, 2), -1_000), ...charges(monthly.slice(2, 4), -2_000)],
        expected: { typicalAmountCents: -2_000, latestAmountCents: -2_000, previousAmountCents: -1_000, occurrences: 4 },
      },
    ];
    for (const { name, list, expected } of cases) {
      it(name, () => {
        const found = only(rowsOf("SERVICE", list));
        assert.ok(found !== undefined);
        assert.deepEqual(
          {
            typicalAmountCents: found.typicalAmountCents,
            latestAmountCents: found.latestAmountCents,
            previousAmountCents: found.previousAmountCents,
            occurrences: found.occurrences,
          },
          expected,
        );
      });
    }
  });

  it("restarts the chain after a gap outside the band", () => {
    const dates = [...spaced("2026-01-05", 30, 3), ...spaced("2026-07-05", 30, 4)];
    const found = only(rowsOf("SERVICE", charges(dates, -1_000)));
    assert.equal(found?.occurrences, 4);
    assert.deepEqual(found?.transactionIds, ["SERVICE-06", "SERVICE-05", "SERVICE-04", "SERVICE-03"]);
  });

  it("does not report a chain that is too short after a gap outside the band", () => {
    const dates = [...spaced("2026-01-05", 30, 3), ...spaced("2026-07-05", 30, 2)];
    assert.equal(only(rowsOf("SERVICE", charges(dates, -1_000))), undefined);
  });

  it("gives the same answer whichever order the rows arrive in", () => {
    const dates = spaced("2026-01-05", 30, 4);
    const rows = [
      ...rowsOf("SERVICE", [{ date: dates[0] ?? "", cents: -1_000 }], { id: "SERVICE-0a" }),
      ...rowsOf("SERVICE", charges(dates, -1_000)),
    ];
    assert.deepEqual(detect([...rows].reverse()), detect(rows));
    assert.equal(only(rows)?.transactionIds.at(-1), "SERVICE-0a");
  });

  it("puts a repeating zero amount in neither list", () => {
    assert.equal(only(rowsOf("TARIFA ISENTA", charges(spaced("2026-01-05", 30, 4), 0))), undefined);
  });

  it("caps the transaction ids at 24, newest first, while counting every occurrence", () => {
    const found = only(rowsOf("SERVICE", charges(spaced("2024-01-05", 30, 30), -1_000)));
    assert.equal(found?.occurrences, 30);
    assert.equal(found?.transactionIds.length, 24);
    assert.equal(found?.transactionIds[0], "SERVICE-29");
    assert.equal(found?.transactionIds.at(-1), "SERVICE-06");
  });

  it("presents the latest row's name and category, the last date and every account", () => {
    const dates = spaced("2026-01-05", 30, 3);
    const rows = [
      ...rowsOf("SERVICE", charges(dates.slice(0, 2), -1_000), { accountId: "acc-b", categoryId: "01000000" }),
      ...rowsOf("SERVICE", charges(dates.slice(2), -1_000), {
        id: "SERVICE-latest",
        accountId: "acc-a",
        categoryId: "02000000",
        counterpartyName: "Service Ltda",
      }),
    ];
    const found = only(rows);
    assert.equal(found?.name, "Service Ltda");
    assert.equal(found?.category, "02000000");
    assert.equal(found?.lastDate, dates[2]);
    assert.deepEqual(found?.accountIds, ["acc-a", "acc-b"]);
    assert.equal(found?.currency, "BRL");
  });

  describe("grouping", () => {
    const dates = spaced("2026-01-05", 30, 4);

    it("groups by document when present, across description spellings", () => {
      const rows = [
        ...rowsOf("GYM ONE", charges(dates.slice(0, 2), -9_900), { document: "12345678000199" }),
        ...rowsOf("GYM 1", charges(dates.slice(2), -9_900), { document: "12345678000199" }),
      ];
      const found = only(rows);
      assert.equal(found?.key, "12345678000199");
      assert.equal(found?.occurrences, 4);
    });

    it("groups by normalized description when there is no document", () => {
      const rows = [
        ...rowsOf("NETFLIX", charges(dates.slice(0, 2), -5_590), { description: "NETFLIX.COM 1" }),
        ...rowsOf("NETFLIX", charges(dates.slice(2), -5_590), { description: "NETFLIX.COM 2" })
          .map((row, index) => ({ ...row, id: `NETFLIX-late-${index}` })),
      ];
      const found = only(rows);
      assert.equal(found?.key, "NETFLIX");
      assert.equal(found?.occurrences, 4);
    });

    it("never mixes currencies under one key", () => {
      const rows = [
        ...rowsOf("CLOUD", charges(dates, -1_000)),
        ...rowsOf("CLOUD-USD", charges(dates, -1_000), { descriptionNorm: "CLOUD", currency: "USD" }),
      ];
      const { debits } = detect(rows);
      assert.deepEqual(debits.map(({ currency, occurrences }) => ({ currency, occurrences })), [
        { currency: "BRL", occurrences: 4 },
        { currency: "USD", occurrences: 4 },
      ]);
    });

    it("reports money in as credits and money out as debits", () => {
      const rows = [
        ...rowsOf("SALARY", charges(dates, 500_000)),
        ...rowsOf("RENT", charges(dates, -200_000)),
      ];
      const { debits, credits } = detect(rows);
      assert.deepEqual(debits.map(({ key }) => key), ["RENT"]);
      assert.deepEqual(credits.map(({ key }) => key), ["SALARY"]);
    });
  });

  it("orders by the size of the typical amount, then by name", () => {
    const dates = spaced("2026-01-05", 30, 3);
    const rows = [
      ...rowsOf("B SMALL", charges(dates, -1_000)),
      ...rowsOf("BIG", charges(dates, -9_000)),
      ...rowsOf("A SMALL", charges(dates, -1_000)),
    ];
    assert.deepEqual(detect(rows).debits.map(({ name }) => name), ["BIG", "A SMALL", "B SMALL"]);
  });

  it("leaves out instalments, own-account transfers and bill payments, but keeps a wrapped counter", () => {
    const dates = spaced("2026-01-05", 30, 4);
    const rows = [
      ...rowsOf("LOJA X", charges(dates, -3_000)).map((row, index) => ({
        ...row,
        instalmentNumber: index + 1,
        instalmentTotal: 6,
      })),
      ...rowsOf("CARD BILL", charges(dates, -150_000), { categoryId: "05100000" }),
      ...rowsOf("OWN TRANSFER", charges(dates, -50_000), { categoryId: "04000000" }),
      ...rowsOf("FEE", charges(spaced("2026-01-05", 30, 4), -5_500)).map((row, index) => ({
        ...row,
        instalmentNumber: [11, 12, 1, 2][index] ?? null,
        instalmentTotal: 12,
      })),
    ];
    const { debits } = detect(rows);
    assert.deepEqual(debits.map(({ key, occurrences }) => ({ key, occurrences })), [{ key: "FEE", occurrences: 4 }]);
  });

  it("leaves out a second instalment purchase from a merchant whose first purchase completed", () => {
    const dates = spaced("2026-01-05", 30, 6);
    const purchaseInstants = ["2026-01-05T10:00:00.000Z", "2026-04-05T10:00:00.000Z"];
    const rows = rowsOf("STUDIO DESK", charges(dates, -2_000)).map((row, index) => ({
      ...row,
      instalmentNumber: (index % 3) + 1,
      instalmentTotal: 3,
      purchaseDate: purchaseInstants[Math.floor(index / 3)] ?? null,
    }));

    assert.deepEqual(detect(rows).debits, []);
  });

  it("treats a 1/1 counter as a plain charge, but two-instalment purchases as instalments", () => {
    const dates = spaced("2026-01-05", 30, 4);
    const single = rowsOf("SINGLE", charges(dates, -1_000), { instalmentNumber: 1, instalmentTotal: 1 })
      .map((row, index) => ({ ...row, description: `SINGLE ${index}` }));
    const twoPart = rowsOf("TWO PART", charges(dates, -2_000)).map((row, index) => ({
      ...row,
      accountId: `card-${Math.floor(index / 2)}`,
      instalmentNumber: (index % 2) + 1,
      instalmentTotal: 2,
    }));
    assert.deepEqual(detect([...single, ...twoPart]).debits.map(({ key }) => key), ["SINGLE"]);
  });
});
