import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Bill } from "../../src/core/bill.ts";
import { openDatabase } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { bill } from "../fakes/bill-builder.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";

function storeAndDb() {
  const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
  return { db, store: createTransactionStore(db, fakeLogger()) };
}

const NEWER: Bill = bill({
  id: "bill-dec",
  closingDate: null,
  dueDate: "2026-12-10",
  totalCents: 45_678,
  minimumPaymentCents: null,
  financeChargesCents: 123,
  paymentsCents: 789,
  paymentCount: 2,
  payments: [
    { id: "pay-2", amountCents: 500, date: "2026-11-22", mode: "BANK_SLIP" },
    { id: null, amountCents: 289, date: null, mode: null },
  ],
});

const OLDER: Bill = bill({ id: "bill-nov", closingDate: "2026-11-01", dueDate: "2026-11-10", payments: [{ id: "pay-1", amountCents: 9_000, date: "2026-10-23", mode: "PIX" }] });

describe("the cached bills", () => {
  it("come back in the order the bank listed them, each with its payments and its summed figures", () => {
    const { store } = storeAndDb();
    store.replaceBills("acc-card", [NEWER, OLDER], "2026-12-01T12:00:00.000Z");

    assert.deepEqual(store.bills("acc-card"), [NEWER, OLDER]);
    assert.equal(store.syncedBillsAt("acc-card"), "2026-12-01T12:00:00.000Z");
  });

  it("are null before the card's bills were ever saved and empty after saving none", () => {
    const { store } = storeAndDb();
    assert.equal(store.bills("acc-card"), null);
    assert.equal(store.syncedBillsAt("acc-card"), undefined);

    store.replaceBills("acc-card", [], null);

    assert.deepEqual(store.bills("acc-card"), []);
    assert.equal(store.syncedBillsAt("acc-card"), null);
  });

  it("replace that card's bills and payments and leave another card's alone", () => {
    const { store } = storeAndDb();
    store.replaceBills("acc-card", [NEWER, OLDER], null);
    store.replaceBills("acc-other", [OLDER], null);

    store.replaceBills("acc-card", [bill({ id: "bill-jan" })], "2027-01-01T12:00:00.000Z");

    assert.deepEqual(store.bills("acc-card")?.map(({ id }) => id), ["bill-jan"]);
    assert.deepEqual(store.bills("acc-other"), [OLDER]);
    assert.deepEqual(store.billPayments({ accountIds: ["acc-card", "acc-other"], from: "2026-01-01", to: "2026-12-31" }).map(({ accountId }) => accountId), ["acc-other"]);
  });
});

describe("billPayments", () => {
  it("lists the dated payments of the asked cards inside the inclusive range, with their bill and place", () => {
    const { store } = storeAndDb();
    store.replaceBills("acc-card", [NEWER, OLDER], null);
    store.replaceBills("acc-other", [bill({ id: "bill-x", payments: [{ id: "pay-x", amountCents: 1, date: "2026-11-22", mode: null }] })], null);

    const listed = store.billPayments({ accountIds: ["acc-card"], from: "2026-10-23", to: "2026-11-22" });

    assert.deepEqual(
      [...listed].sort((left, right) => left.date.localeCompare(right.date)),
      [
        { accountId: "acc-card", billId: "bill-nov", position: 0, id: "pay-1", amountCents: 9_000, date: "2026-10-23", mode: "PIX" },
        { accountId: "acc-card", billId: "bill-dec", position: 0, id: "pay-2", amountCents: 500, date: "2026-11-22", mode: "BANK_SLIP" },
      ],
    );
  });

  it("leaves out payments a day outside the range", () => {
    const { store } = storeAndDb();
    store.replaceBills("acc-card", [NEWER, OLDER], null);

    assert.deepEqual(store.billPayments({ accountIds: ["acc-card"], from: "2026-10-24", to: "2026-11-21" }), []);
  });

  it("answers nothing for no cards", () => {
    const { store } = storeAndDb();
    store.replaceBills("acc-card", [NEWER], null);

    assert.deepEqual(store.billPayments({ accountIds: [], from: "2000-01-01", to: "2100-01-01" }), []);
  });
});

describe("replaceBills", () => {
  it("keeps the previous bills and stamp when an insert fails", () => {
    const { db, store } = storeAndDb();
    store.replaceBills("acc-card", [OLDER], "2026-11-01T12:00:00.000Z");
    db.exec("CREATE TRIGGER refuse_payment BEFORE INSERT ON bill_payments BEGIN SELECT RAISE(ABORT, 'refused'); END");

    assert.throws(() => store.replaceBills("acc-card", [NEWER], "2026-12-01T12:00:00.000Z"), /refused/u);

    assert.deepEqual(store.bills("acc-card"), [OLDER]);
    assert.equal(store.syncedBillsAt("acc-card"), "2026-11-01T12:00:00.000Z");
  });
});
