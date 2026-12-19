import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GROUP_BY, type GroupBy } from "../../src/core/aggregate.ts";
import { compareSpending, type SpendingChange, type SpendingComparison } from "../../src/core/compare-spending.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { derived } from "../fakes/transaction-builder.ts";

const TODAY = "2026-12-14";

type Rows = readonly DerivedTransaction[];

function compare(rowsA: Rows, rowsB: Rows, groupBy: GroupBy = GROUP_BY.merchant): SpendingComparison {
  return compareSpending({
    periodA: { startDate: "2026-10-01", endDate: "2026-10-31", rows: rowsA },
    periodB: { startDate: "2026-11-01", endDate: "2026-11-30", rows: rowsB },
    today: TODAY,
    groupBy,
  });
}

function spend(merchant: string, cents: number, extra: Partial<DerivedTransaction> = {}): DerivedTransaction {
  return derived({ id: `${merchant}-${String(cents)}-${extra.localDate ?? ""}-${extra.id ?? ""}`, descriptionNorm: merchant, amountCents: -cents, ...extra });
}

/** One row of spending, or none at all for zero, so a table can describe an empty period. */
function spendings(merchant: string, cents: number, extra: Partial<DerivedTransaction> = {}): Rows {
  if (cents === 0) {
    return [];
  }
  return [spend(merchant, cents, extra)];
}

function keyed(change: SpendingChange | undefined): Extract<SpendingChange, { kind: "keyed" }> {
  assert.ok(change?.kind === "keyed");
  return change;
}

function byKey(comparison: SpendingComparison, key: string | null): Extract<SpendingChange, { kind: "keyed" }> | undefined {
  return comparison.changes.find((change): change is Extract<SpendingChange, { kind: "keyed" }> => change.kind === "keyed" && change.key === key);
}

function assertInvariants(comparison: SpendingComparison): void {
  const sum = (field: "spentACents" | "spentBCents" | "changeCents"): number => comparison.changes.reduce((total, change) => total + change[field], 0);
  assert.equal(sum("spentACents"), comparison.periodA.spentCents);
  assert.equal(sum("spentBCents"), comparison.periodB.spentCents);
  assert.equal(sum("changeCents"), comparison.changeCents);
}

describe("compareSpending status", () => {
  const comparison = compare(
    [spend("UBER", 3_000), spend("IFOOD", 4_000), derived({ id: "own", descriptionNorm: "TRANSFER", categoryId: "04000000", amountCents: -9_000 })],
    [spend("NETFLIX", 5_590), spend("IFOOD", 5_000), derived({ id: "own-b", descriptionNorm: "TRANSFER", categoryId: "04000000", amountCents: -9_000 })],
  );

  it("labels a merchant seen only in the comparison period as new, with no percent", () => {
    assert.deepEqual(byKey(comparison, "NETFLIX"), {
      kind: "keyed", key: "NETFLIX", name: null, status: "new", spentACents: 0, spentBCents: 5_590, changeCents: 5_590, changeTenths: null,
    });
  });

  it("labels a merchant seen only in the base period as gone, with no percent", () => {
    assert.deepEqual(byKey(comparison, "UBER"), {
      kind: "keyed", key: "UBER", name: null, status: "gone", spentACents: 3_000, spentBCents: 0, changeCents: -3_000, changeTenths: null,
    });
  });

  it("labels a merchant seen in both as changed, with the percent in tenths", () => {
    assert.deepEqual(byKey(comparison, "IFOOD"), {
      kind: "keyed", key: "IFOOD", name: null, status: "changed", spentACents: 4_000, spentBCents: 5_000, changeCents: 1_000, changeTenths: 250,
    });
  });

  it("omits a group with no spending in either period, such as a transfer between own accounts", () => {
    assert.equal(byKey(comparison, "TRANSFER"), undefined);
    assert.equal(comparison.changes.length, 3);
  });

  it("omits a group that only received money", () => {
    assert.deepEqual(compare([derived({ descriptionNorm: "SALARY", amountCents: 100_000 })], []).changes, []);
  });

  it("calls an equal non-zero spend changed, at zero percent", () => {
    const same = keyed(compare([spend("GYM", 10_000)], [spend("GYM", 10_000)]).changes[0]);

    assert.equal(same.status, "changed");
    assert.equal(same.changeCents, 0);
    assert.equal(same.changeTenths, 0);
  });

  it("totals the change across the periods", () => {
    assert.equal(comparison.changeCents, 5_590 + 5_000 - 3_000 - 4_000);
    assert.equal(comparison.changeTenths, 513);
    assertInvariants(comparison);
  });
});

describe("compareSpending percent", () => {
  const PERCENTS: readonly { readonly spentA: number; readonly spentB: number; readonly tenths: number | null }[] = [
    { spentA: 400, spentB: 401, tenths: 3 },
    { spentA: 400, spentB: 399, tenths: -3 },
    { spentA: 8, spentB: 9, tenths: 125 },
    { spentA: 8, spentB: 7, tenths: -125 },
    { spentA: 3, spentB: 1, tenths: -667 },
    { spentA: 3, spentB: 5, tenths: 667 },
    { spentA: 100, spentB: 100, tenths: 0 },
    { spentA: 5_000, spentB: 4_999, tenths: 0 },
    { spentA: 1_999, spentB: 2_000, tenths: 1 },
    { spentA: 2_001, spentB: 2_000, tenths: 0 },
    { spentA: 0, spentB: 700, tenths: null },
  ];

  for (const { spentA, spentB, tenths } of PERCENTS) {
    it(`${String(spentA)} → ${String(spentB)} is ${String(tenths)} tenths of a percent`, () => {
      const comparison = compare(spendings("SHOP", spentA), [spend("SHOP", spentB)]);

      assert.equal(keyed(comparison.changes[0]).changeTenths, tenths);
      assert.equal(comparison.changeTenths, tenths);
    });
  }

  it("never reports a negative zero", () => {
    assert.ok(Object.is(compare([spend("SHOP", 5_000)], [spend("SHOP", 4_999)]).changeTenths, 0));
  });
});

describe("compareSpending periods", () => {
  const DAILY: readonly { readonly spent: number; readonly startDate: string; readonly endDate: string; readonly days: number; readonly perDay: number }[] = [
    { spent: 100, startDate: "2026-11-01", endDate: "2026-11-03", days: 3, perDay: 33 },
    { spent: 200, startDate: "2026-11-01", endDate: "2026-11-03", days: 3, perDay: 67 },
    { spent: 50, startDate: "2026-01-01", endDate: "2026-04-10", days: 100, perDay: 1 },
    { spent: 49, startDate: "2026-01-01", endDate: "2026-04-10", days: 100, perDay: 0 },
    { spent: 0, startDate: "2026-10-01", endDate: "2026-10-31", days: 31, perDay: 0 },
    { spent: 700, startDate: "2026-11-20", endDate: "2026-11-20", days: 1, perDay: 700 },
  ];

  for (const { spent, startDate, endDate, days, perDay } of DAILY) {
    it(`${String(spent)} cents over ${startDate}…${endDate} is ${String(days)} days at ${String(perDay)} a day`, () => {
      const rows = spendings("SHOP", spent, { localDate: startDate });
      const { periodB } = compareSpending({
        periodA: { startDate: "2026-10-01", endDate: "2026-10-31", rows: [] },
        periodB: { startDate, endDate, rows },
        today: TODAY,
        groupBy: GROUP_BY.merchant,
      });

      assert.deepEqual(periodB, { startDate, endDate, days, spentCents: spent, spentPerDayCents: perDay, upcoming: { totalCents: 0, count: 0 }, saved: { depositedCents: 0, withdrawnCents: 0 } });
    });
  }

  it("keeps a future instalment out of spending and reports it per period", () => {
    const comparison = compareSpending({
      periodA: { startDate: "2026-11-01", endDate: "2026-11-30", rows: [spend("STORE", 1_000, { localDate: "2026-11-10" })] },
      periodB: { startDate: "2026-12-01", endDate: "2026-12-31", rows: [spend("STORE", 1_000, { localDate: "2026-12-10" }), spend("STORE", 2_500, { localDate: "2026-12-20" })] },
      today: TODAY,
      groupBy: GROUP_BY.merchant,
    });

    assert.equal(comparison.periodB.spentCents, 1_000);
    assert.deepEqual(comparison.periodB.upcoming, { totalCents: -2_500, count: 1 });
    assert.deepEqual(comparison.periodA.upcoming, { totalCents: 0, count: 0 });
    assert.equal(keyed(comparison.changes[0]).spentBCents, 1_000);
  });

  it("counts a row in both periods when they overlap", () => {
    const shared = spend("SHOP", 1_000, { localDate: "2026-10-15" });
    const comparison = compareSpending({
      periodA: { startDate: "2026-10-01", endDate: "2026-10-20", rows: [shared] },
      periodB: { startDate: "2026-10-10", endDate: "2026-10-31", rows: [shared, spend("SHOP", 500, { localDate: "2026-10-25" })] },
      today: TODAY,
      groupBy: GROUP_BY.merchant,
    });

    assert.deepEqual([comparison.periodA.spentCents, comparison.periodB.spentCents, comparison.changeCents], [1_000, 1_500, 500]);
  });
});

describe("compareSpending ordering and cap", () => {
  it("breaks a category tie by key, uncategorized first", () => {
    const comparison = compare(
      [spend("DOWN", 900), derived({ id: "u-a", categoryId: null, amountCents: -100 })],
      [spend("UP", 1_400), derived({ id: "n-b", categoryId: null, amountCents: -600 })],
      GROUP_BY.category,
    );

    assert.deepEqual(comparison.changes.map((change) => change.kind === "keyed" && change.key), [null, "01000000"]);
    assertInvariants(comparison);
  });

  it("orders merchants by how much they moved, either way, and breaks ties by key", () => {
    const comparison = compare([spend("DOWN", 900), spend("SAME", 100), spend("TIE-B", 100)], [spend("UP", 500), spend("SAME", 100), spend("TIE-A", 100)]);

    assert.deepEqual(comparison.changes.map((change) => change.kind === "keyed" && change.key), ["DOWN", "UP", "TIE-A", "TIE-B", "SAME"]);
  });

  it("puts the no-counterparty group first among ties", () => {
    const comparison = compare([], [derived({ id: "doc", document: "12345678000190", amountCents: -100 }), derived({ id: "none", document: null, amountCents: -100 })], GROUP_BY.counterparty);

    assert.deepEqual(comparison.changes.map((change) => change.kind === "keyed" && change.key), [null, "12345678000190"]);
  });

  /** `count` merchants spending 100 each in the base period, and 10, 20, 30… more in the comparison. */
  const merchants = (count: number, growth: 0 | 1): Rows => Array.from({ length: count }, (_, index) => spend(`M${String(index).padStart(2, "0")}`, 100 + growth * (index + 1) * 10));

  it("keeps twenty merchants without an others entry", () => {
    const comparison = compare(merchants(20, 0), merchants(20, 1));

    assert.equal(comparison.changes.length, 20);
    assert.ok(comparison.changes.every((change) => change.kind === "keyed"));
  });

  it("folds the twenty-first merchant into others with its money", () => {
    const comparison = compare(merchants(21, 0), merchants(21, 1));
    const others = comparison.changes.at(-1);

    assert.equal(comparison.changes.length, 21);
    assert.deepEqual(others, { kind: "others", groupCount: 1, spentACents: 100, spentBCents: 110, changeCents: 10, changeTenths: 100 });
    assertInvariants(comparison);
  });

  it("matches merchants across periods before the cap, so a small base spender is changed, not new", () => {
    const rowsA = [...Array.from({ length: 24 }, (_, index) => spend(`BIG${String(index).padStart(2, "0")}`, 10_000 + index)), spend("SMALL", 10)];
    const rowsB = [spend("SMALL", 90_000)];
    const comparison = compare(rowsA, rowsB);
    const others = comparison.changes.at(-1);

    assert.deepEqual(keyed(comparison.changes[0]), {
      kind: "keyed", key: "SMALL", name: null, status: "changed", spentACents: 10, spentBCents: 90_000, changeCents: 89_990, changeTenths: 8_999_000,
    });
    assert.ok(others?.kind === "others");
    assert.equal(others.groupCount, 5);
    assert.equal(others.spentBCents, 0);
    assert.equal(others.changeTenths, -1_000);
    assertInvariants(comparison);
  });

  it("gives others no percent when the base period spent nothing on them", () => {
    const comparison = compare([], merchants(21, 1));

    assert.equal(comparison.changes.at(-1)?.changeTenths, null);
    assert.equal(comparison.changeTenths, null);
  });

  it("never folds categories", () => {
    const rows = Array.from({ length: 25 }, (_, index) => derived({ id: `c-${String(index)}`, descriptionNorm: `M${String(index)}`, amountCents: -100 }));

    assert.equal(compare([], rows, GROUP_BY.month).changes.length, 1);
    assert.ok(compare([], rows, GROUP_BY.category).changes.every((change) => change.kind === "keyed"));
  });

  it("names a counterparty after its most recent name across both periods", () => {
    const comparison = compare(
      [derived({ id: "a", document: "12345678000190", localDate: "2026-10-05", counterpartyName: "OLD NAME" })],
      [derived({ id: "b", document: "12345678000190", localDate: "2026-11-05", counterpartyName: "NEW NAME" }), derived({ id: "c", document: null, counterpartyName: "LOOSE" })],
      GROUP_BY.counterparty,
    );

    assert.equal(byKey(comparison, "12345678000190")?.name, "NEW NAME");
    assert.equal(byKey(comparison, null)?.name, null);
  });

  it("names a counterparty seen in one period only", () => {
    const comparison = compare(
      [derived({ id: "a", document: "11111111000111", localDate: "2026-10-05", counterpartyName: "GONE PAYEE" })],
      [derived({ id: "b", document: "22222222000122", localDate: "2026-11-05", counterpartyName: "NEW PAYEE" })],
      GROUP_BY.counterparty,
    );

    assert.equal(byKey(comparison, "11111111000111")?.name, "GONE PAYEE");
    assert.equal(byKey(comparison, "22222222000122")?.name, "NEW PAYEE");
  });
});

describe("compareSpending by card", () => {
  const card = (lastFour: string, cents: number): DerivedTransaction => derived({ id: `c-${lastFour}-${String(cents)}`, accountId: "card-a", cardLastFour: lastFour, amountCents: -cents });

  it("joins each card by account and last four, so the same number on two accounts stays apart", () => {
    const comparison = compare(
      [card("1111", 300), derived({ id: "b-1111", accountId: "card-b", cardLastFour: "1111", amountCents: -50 })],
      [card("1111", 1_700), card("3333", 300)],
      GROUP_BY.card,
    );

    const key = (accountId: string, lastFour: string): string => JSON.stringify(["card", accountId, lastFour]);
    assert.deepEqual([keyed(byKey(comparison, key("card-a", "1111"))).status, keyed(byKey(comparison, key("card-a", "3333"))).status, keyed(byKey(comparison, key("card-b", "1111"))).status], ["changed", "new", "gone"]);
    assertInvariants(comparison);
  });

  it("folds the twenty-first card into others, like merchants", () => {
    const cards = (growth: 0 | 1): Rows => Array.from({ length: 21 }, (_, index) => card(String(5000 + index), 100 + growth * (index + 1) * 10));
    const comparison = compare(cards(0), cards(1), GROUP_BY.card);

    assert.equal(comparison.changes.length, 21);
    assert.equal(comparison.changes.at(-1)?.kind, "others");
    assertInvariants(comparison);
  });
});

describe("compareSpending and money set aside", () => {
  const POT = "TRANSFERENCIA_SALDO_RESERVADO";
  const rowsA = [spend("GROCER", 1_000, { localDate: "2026-10-05" }), derived({ id: "pot-out", descriptionNorm: "DINHEIRO RETIRADO", categoryId: "05060000", operationType: POT, amountCents: 400, localDate: "2026-10-06" })];
  const rowsB = [spend("GROCER", 1_500, { localDate: "2026-11-05" }), derived({ id: "cdb", descriptionNorm: "APLICACAO CDB", categoryId: "03000000", amountCents: -9_000, localDate: "2026-11-06" })];

  it("reports what each period set aside", () => {
    const comparison = compare(rowsA, rowsB);

    assert.deepEqual(comparison.periodA.saved, { depositedCents: 0, withdrawnCents: 400 });
    assert.deepEqual(comparison.periodB.saved, { depositedCents: 9_000, withdrawnCents: 0 });
  });

  it("compares spending only, so a group that only set money aside never appears", () => {
    for (const groupBy of [GROUP_BY.merchant, GROUP_BY.category]) {
      const comparison = compare(rowsA, rowsB, groupBy);

      assert.equal(comparison.changeCents, 500);
      assert.equal(comparison.changes.length, 1, groupBy);
    }
  });
});
