import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { aggregate, type CountedTransaction } from "../../src/core/aggregate.ts";
import type { ListedBillPayment } from "../../src/core/bill.ts";
import { billPaymentWindow, markBillPayments, matchListedPayments, pairBillPayments } from "../../src/core/bill-payment.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { derived } from "../fakes/transaction-builder.ts";

const TODAY = "2026-12-20";

function debit(id: string, localDate: string, amountCents: number, connectionId = "conn-1"): DerivedTransaction {
  return derived({ id, accountId: `checking-${connectionId}`, connectionId, localDate, amountCents: -amountCents, categoryId: "05000000" });
}

function credit(id: string, localDate: string, amountCents: number, connectionId = "conn-1"): DerivedTransaction {
  return derived({ id, accountId: `card-${connectionId}`, connectionId, accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate, amountCents, categoryId: "05100000" });
}

function sorted(ids: ReadonlySet<string>): readonly string[] {
  return [...ids].sort();
}

/** The same rows in three orders: as given, reversed, and odd positions first. */
function orders<Row>(rows: readonly Row[]): readonly (readonly Row[])[] {
  return [rows, [...rows].reverse(), [...rows.filter((_, index) => index % 2 === 1), ...rows.filter((_, index) => index % 2 === 0)]];
}

function pairsInEveryOrder(rows: readonly DerivedTransaction[]): readonly string[] {
  const results = orders(rows).map((order) => sorted(pairBillPayments(order, TODAY)));
  for (const result of results) {
    assert.deepEqual(result, results[0]);
  }
  return results[0] ?? [];
}

describe("pairBillPayments: which rows pair", () => {
  const cases: readonly { readonly name: string; readonly rows: readonly DerivedTransaction[]; readonly paired: readonly string[] }[] = [
    { name: "same day", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-10", 30_000)], paired: ["c", "d"] },
    { name: "credit one day later", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-11", 30_000)], paired: ["c", "d"] },
    { name: "credit one day earlier", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-09", 30_000)], paired: ["c", "d"] },
    { name: "credit three days later", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-13", 30_000)], paired: ["c", "d"] },
    { name: "credit three days earlier", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-07", 30_000)], paired: ["c", "d"] },
    { name: "four days later", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-14", 30_000)], paired: [] },
    { name: "four days earlier", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-06", 30_000)], paired: [] },
    { name: "one cent off", rows: [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-10", 30_001)], paired: [] },
    {
      name: "a debit on a card and a credit on a checking account",
      rows: [
        derived({ id: "card-debit", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-11-10", amountCents: -30_000 }),
        derived({ id: "bank-credit", accountType: "BANK", localDate: "2026-11-10", amountCents: 30_000 }),
      ],
      paired: [],
    },
    {
      name: "investment and loan rows",
      rows: [
        derived({ id: "investment", accountType: "INVESTMENT", localDate: "2026-11-10", amountCents: -30_000 }),
        derived({ id: "loan", accountType: "LOAN", localDate: "2026-11-10", amountCents: -30_000 }),
        credit("c", "2026-11-10", 30_000),
      ],
      paired: [],
    },
    { name: "zero amounts", rows: [debit("d", "2026-11-10", 0), credit("c", "2026-11-10", 0)], paired: [] },
    { name: "a debit dated after today", rows: [debit("d", "2026-12-21", 30_000), credit("c", "2026-12-20", 30_000)], paired: [] },
    { name: "a credit dated after today", rows: [debit("d", "2026-12-20", 30_000), credit("c", "2026-12-21", 30_000)], paired: [] },
    { name: "across banks when it is the only candidate", rows: [debit("d", "2026-11-10", 30_000, "conn-2"), credit("c", "2026-11-11", 30_000)], paired: ["c", "d"] },
  ];
  for (const { name, rows, paired } of cases) {
    it(name, () => {
      assert.deepEqual(pairsInEveryOrder(rows), paired);
    });
  }
});

describe("pairBillPayments: one to one", () => {
  it("pairs the same-connection debit even when the cross-bank one is closer in days", () => {
    const rows = [debit("same", "2026-11-07", 30_000), debit("cross", "2026-11-10", 30_000, "conn-2"), credit("c", "2026-11-10", 30_000)];
    assert.deepEqual(pairsInEveryOrder(rows), ["c", "same"]);
  });

  it("pairs the closer of two same-connection debits", () => {
    const rows = [debit("far", "2026-11-08", 30_000), debit("near", "2026-11-09", 30_000), credit("c", "2026-11-10", 30_000)];
    assert.deepEqual(pairsInEveryOrder(rows), ["c", "near"]);
  });

  it("pairs the lower debit id at equal distance", () => {
    const rows = [debit("d-b", "2026-11-09", 30_000), debit("d-a", "2026-11-11", 30_000), credit("c", "2026-11-10", 30_000)];
    assert.deepEqual(pairsInEveryOrder(rows), ["c", "d-a"]);
  });

  it("pairs the lower credit id at equal distance", () => {
    const rows = [debit("d", "2026-11-10", 30_000), credit("c-b", "2026-11-09", 30_000), credit("c-a", "2026-11-11", 30_000)];
    assert.deepEqual(pairsInEveryOrder(rows), ["c-a", "d"]);
  });

  it("never uses a credit twice: three debits and two credits make two pairs", () => {
    const rows = [
      debit("d-1", "2026-11-10", 30_000), debit("d-2", "2026-11-10", 30_000), debit("d-3", "2026-11-10", 30_000),
      credit("c-1", "2026-11-10", 30_000), credit("c-2", "2026-11-10", 30_000),
    ];
    assert.deepEqual(pairsInEveryOrder(rows), ["c-1", "c-2", "d-1", "d-2"]);
  });

  it("reads a row listed twice as one row", () => {
    const pair = [debit("d", "2026-11-10", 30_000), credit("c", "2026-11-10", 30_000)];
    assert.deepEqual(sorted(pairBillPayments([...pair, debit("d", "2026-11-10", 30_000)], TODAY)), ["c", "d"]);
  });
});

describe("markBillPayments", () => {
  it("keeps order, length and the bill month, and stamps only the paired rows", () => {
    const rows: readonly CountedTransaction[] = [
      { ...credit("c", "2026-11-10", 30_000), billMonth: "2026-11" },
      derived({ id: "groceries", localDate: "2026-11-10", amountCents: -5_000, categoryId: "11000000" }),
      debit("d", "2026-11-10", 30_000),
    ];
    const marked = markBillPayments(rows, rows, [], TODAY);
    assert.deepEqual(marked.map((row) => row.id), ["c", "groceries", "d"]);
    assert.deepEqual(marked.map((row) => row.billPayment), [true, undefined, true]);
    assert.equal(marked[0]?.billMonth, "2026-11");
    assert.equal("billPayment" in (marked[1] ?? {}), false);
  });

  it("finds a partner among the candidates that is not in the rows", () => {
    const rows: readonly CountedTransaction[] = [debit("d", "2026-11-30", 30_000)];
    const marked = markBillPayments(rows, [...rows, credit("c", "2026-12-01", 30_000)], [], TODAY);
    assert.equal(marked[0]?.billPayment, true);
  });

  it("stamps a paired row whose category the user corrected: the rule decides what the stamp means", () => {
    const corrected = { ...debit("d", "2026-11-10", 30_000), category: "11000000" as const, categorySrc: "override" as const };
    const rows: readonly CountedTransaction[] = [corrected, credit("c", "2026-11-10", 30_000)];
    assert.deepEqual(markBillPayments(rows, rows, [], TODAY).map((row) => row.billPayment), [true, true]);
  });
});

describe("billPaymentWindow", () => {
  it("is null without rows", () => {
    assert.equal(billPaymentWindow([]), null);
  });

  it("reaches twice the pairing window past the first and last row", () => {
    assert.deepEqual(billPaymentWindow([{ localDate: "2026-11-30" }, { localDate: "2026-11-01" }, { localDate: "2026-11-15" }]), { from: "2026-10-26", to: "2026-12-06" });
  });
});

describe("markBillPayments with no listed bill payments", () => {
  it("stamps exactly the rows #43's pairing finds", () => {
    const rows: readonly CountedTransaction[] = [
      debit("d", "2026-11-10", 30_000),
      credit("c", "2026-11-10", 30_000),
      credit("unpaired", "2026-11-12", 12_000),
      derived({ id: "groceries", localDate: "2026-11-10", amountCents: -5_000, categoryId: "11000000" }),
    ];
    const paired = pairBillPayments(rows, TODAY);

    const marked = markBillPayments(rows, rows, [], TODAY);

    assert.deepEqual(marked.map((row) => row.billPayment === true), rows.map((row) => paired.has(row.id)));
    assert.deepEqual(marked.map((row) => row.billPayment === true), [true, true, false, false]);
  });
});

/** A payment the card's cached bill lists. */
function listed(amountCents: number, date: string, overrides: Partial<ListedBillPayment> = {}): ListedBillPayment {
  return { accountId: "card-conn-1", billId: "bill-1", position: 0, id: `pay-${date}-${amountCents}`, amountCents, date, mode: "BANK_SLIP", ...overrides };
}

/** The ids `matchListedPayments` returns, checked to be the same in every order of the candidates and of the entries. */
function listedInEveryOrder(candidates: readonly DerivedTransaction[], entries: readonly ListedBillPayment[]): readonly string[] {
  const paired = pairBillPayments(candidates, TODAY);
  const results = orders(candidates).flatMap((rows) => orders(entries).map((order) => sorted(matchListedPayments(rows, paired, order, TODAY))));
  for (const result of results) {
    assert.deepEqual(result, results[0]);
  }
  return results[0] ?? [];
}

describe("matchListedPayments: which unpaired card credits the bill's list claims", () => {
  const cases: readonly {
    readonly name: string;
    readonly candidates: readonly DerivedTransaction[];
    readonly entries: readonly ListedBillPayment[];
    readonly stamped: readonly string[];
  }[] = [
    { name: "same card, amount and day", candidates: [credit("c", "2026-11-22", 25_000)], entries: [listed(25_000, "2026-11-22")], stamped: ["c"] },
    { name: "the entry a day before", candidates: [credit("c", "2026-11-22", 25_000)], entries: [listed(25_000, "2026-11-21")], stamped: [] },
    { name: "the entry a day after", candidates: [credit("c", "2026-11-22", 25_000)], entries: [listed(25_000, "2026-11-23")], stamped: [] },
    { name: "one cent off", candidates: [credit("c", "2026-11-22", 25_000)], entries: [listed(25_001, "2026-11-22")], stamped: [] },
    { name: "another card's entry", candidates: [credit("c", "2026-11-22", 25_000)], entries: [listed(25_000, "2026-11-22", { accountId: "card-conn-2" })], stamped: [] },
    {
      name: "a debit on the card and a checking-account credit",
      candidates: [
        derived({ id: "card-debit", accountId: "card-conn-1", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-11-22", amountCents: -25_000 }),
        derived({ id: "bank-credit", accountId: "card-conn-1", accountType: "BANK", localDate: "2026-11-22", amountCents: 25_000 }),
      ],
      entries: [listed(25_000, "2026-11-22"), listed(-25_000, "2026-11-22")],
      stamped: [],
    },
    { name: "a credit dated after today", candidates: [credit("c", "2026-12-21", 25_000)], entries: [listed(25_000, "2026-12-21")], stamped: [] },
    { name: "two entries, two credits", candidates: [credit("a", "2026-11-22", 25_000), credit("b", "2026-11-22", 25_000)], entries: [listed(25_000, "2026-11-22", { id: "p1" }), listed(25_000, "2026-11-22", { id: "p2" })], stamped: ["a", "b"] },
    { name: "one entry, two credits: the lower id", candidates: [credit("b", "2026-11-22", 25_000), credit("a", "2026-11-22", 25_000)], entries: [listed(25_000, "2026-11-22")], stamped: ["a"] },
    {
      name: "the same payment id listed on two bills is one payment",
      candidates: [credit("a", "2026-11-22", 25_000), credit("b", "2026-11-22", 25_000)],
      entries: [listed(25_000, "2026-11-22", { id: "p1", billId: "bill-1" }), listed(25_000, "2026-11-22", { id: "p1", billId: "bill-2" })],
      stamped: ["a"],
    },
    {
      name: "two id-less payments on one bill are two payments",
      candidates: [credit("a", "2026-11-22", 25_000), credit("b", "2026-11-22", 25_000)],
      entries: [listed(25_000, "2026-11-22", { id: null, position: 0 }), listed(25_000, "2026-11-22", { id: null, position: 1 })],
      stamped: ["a", "b"],
    },
    {
      name: "an entry belongs to the credit #43 already paired, so a second credit of that amount that day stays unstamped",
      candidates: [debit("d", "2026-11-22", 25_000), credit("z-paired", "2026-11-22", 25_000), credit("a-other", "2026-11-22", 25_000)],
      entries: [listed(25_000, "2026-11-22")],
      stamped: [],
    },
  ];

  for (const { name, candidates, entries, stamped } of cases) {
    it(name, () => {
      assert.deepEqual(listedInEveryOrder(candidates, entries), stamped);
    });
  }
});

describe("markBillPayments with the bill's payment list", () => {
  it("stamps an unpaired listed credit next to #43's pair, keeping order and the bill month", () => {
    const rows: readonly CountedTransaction[] = [
      { ...credit("listed", "2026-11-22", 25_000), billMonth: "2026-11" },
      debit("d", "2026-11-10", 30_000),
      credit("c", "2026-11-10", 30_000),
      credit("refund", "2026-11-24", 4_000),
    ];

    const marked = markBillPayments(rows, rows, [listed(25_000, "2026-11-22")], TODAY);

    assert.deepEqual(marked.map((row) => row.id), ["listed", "d", "c", "refund"]);
    assert.deepEqual(marked.map((row) => row.billPayment), [true, true, true, undefined]);
    assert.equal(marked[0]?.billMonth, "2026-11");
  });

  const CATEGORIES: readonly { readonly name: string; readonly row: Partial<CountedTransaction> }[] = [
    { name: "filed under another category", row: { categoryId: "12020000", category: "12000000", subcategory: "12020000" } },
    { name: "filed as a plain transfer", row: { categoryId: "05000000", category: "05000000", subcategory: null } },
    { name: "categorised by Pluggy", row: { categoryId: "08090000", category: "08000000", subcategory: "08090000", categorySrc: "pluggy" } },
  ];

  for (const { name, row } of CATEGORIES) {
    it(`stamps a listed credit ${name}: the category plays no part`, () => {
      const rows: readonly CountedTransaction[] = [{ ...credit("listed", "2026-11-22", 25_000), ...row }];

      const marked = markBillPayments(rows, rows, [listed(25_000, "2026-11-22")], TODAY);

      assert.equal(aggregate(rows, TODAY).receivedCents, 25_000);
      assert.equal(marked[0]?.billPayment, true);
      assert.equal(aggregate(marked, TODAY).receivedCents, 0);
    });
  }

  for (const categorySrc of ["override", "counterparty"] as const) {
    it(`leaves a stamped credit the user corrected (${categorySrc}) in received`, () => {
      const rows: readonly CountedTransaction[] = [{ ...credit("listed", "2026-11-22", 25_000), category: "01000000", subcategory: null, categorySrc }];

      const marked = markBillPayments(rows, rows, [listed(25_000, "2026-11-22")], TODAY);

      assert.equal(marked[0]?.billPayment, true);
      assert.equal(aggregate(marked, TODAY).receivedCents, 25_000);
    });
  }
});
