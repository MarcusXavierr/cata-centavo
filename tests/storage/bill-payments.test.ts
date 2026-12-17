import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { aggregate, type Aggregate } from "../../src/core/aggregate.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { readSpendingPeriod } from "../../src/mcp/tools/spending-period.ts";
import { createCategoryWriter } from "../../src/storage/categories.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";

import { account } from "../fakes/fake-bank.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { tx } from "../fakes/transaction-builder.ts";

const TODAY = "2026-12-15";
const RANGE = { startDate: "2026-11-01", endDate: "2026-11-30" };
const DEBIT_DOC = "55555555000155";
const ACCOUNTS = [account("acc-bank"), account("acc-card", { type: "CREDIT", subtype: "CREDIT_CARD" })];

function bank(id: string, amountCents: number, categoryId: string, extra: Partial<Transaction> = {}): Transaction {
  return tx({ id, accountId: "acc-bank", localDate: "2026-11-10", occurredAt: "2026-11-10T15:00:00.000Z", amountCents, categoryId, ...extra });
}

function card(id: string, amountCents: number, categoryId: string): Transaction {
  return tx({ id, accountId: "acc-card", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-11-10", occurredAt: "2026-11-10T15:00:00.000Z", amountCents, categoryId });
}

/** One checking account and one card, on real files, read the way the spending tools read them. */
function setup(bankRows: readonly Transaction[], cardRows: readonly Transaction[]) {
  const dir = mkdtempSync(join(tmpdir(), "cata-bill-payment-test-"));
  const opened = openDatabases({ cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") });
  const store = createTransactionStore(opened.db, fakeLogger());
  store.replaceAccount("acc-bank", "conn-1", bankRows, null);
  store.replaceAccount("acc-card", "conn-1", cardRows, null);
  const writer = createCategoryWriter(opened.db, { now: () => new Date("2026-12-15T12:00:00.000Z") });
  const totals = (groupBy?: "category"): Aggregate => aggregate(readSpendingPeriod({ reader: store, input: RANGE, accounts: ACCOUNTS, cycles: null, today: TODAY }).rows, TODAY, groupBy);
  const cleanup = () => {
    try {
      opened.db.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  };
  return { writer, totals, cleanup };
}

const PAIR = { bankRows: [bank("debit", -30_000, "05000000", { document: DEBIT_DOC })], cardRows: [card("credit", 30_000, "05060000")] };

describe("a correction moves only the corrected side of a bill payment", () => {
  it("leaves an uncorrected pair out of spent and received", () => {
    const { totals, cleanup } = setup(PAIR.bankRows, PAIR.cardRows);
    try {
      assert.equal(totals().spentCents, 0);
      assert.equal(totals().receivedCents, 0);
    } finally {
      cleanup();
    }
  });

  it("counts a debit corrected to food, while its card credit stays out of received", () => {
    const { writer, totals, cleanup } = setup(PAIR.bankRows, PAIR.cardRows);
    try {
      writer.setCategory(["debit"], "11000000");
      const result = totals("category");
      assert.equal(result.spentCents, 30_000);
      assert.equal(result.receivedCents, 0);
      assert.equal(result.groups.find((group) => "key" in group && group.key === "11000000")?.spentCents, 30_000);
    } finally {
      cleanup();
    }
  });

  it("counts a card credit corrected to income, while its debit stays out of spent", () => {
    const { writer, totals, cleanup } = setup(PAIR.bankRows, PAIR.cardRows);
    try {
      writer.setCategory(["credit"], "01000000");
      assert.equal(totals().receivedCents, 30_000);
      assert.equal(totals().spentCents, 0);
    } finally {
      cleanup();
    }
  });

  it("treats a counterparty rule like a row correction", () => {
    const { writer, totals, cleanup } = setup(PAIR.bankRows, PAIR.cardRows);
    try {
      writer.setCounterpartyCategory(DEBIT_DOC, "11000000");
      assert.equal(totals().spentCents, 30_000);
      assert.equal(totals().receivedCents, 0);
    } finally {
      cleanup();
    }
  });

  it("keeps a debit corrected to an own transfer out, following the correction", () => {
    const { writer, totals, cleanup } = setup(PAIR.bankRows, PAIR.cardRows);
    try {
      writer.setCategory(["debit"], "04000000");
      assert.equal(totals().spentCents, 0);
    } finally {
      cleanup();
    }
  });
});

describe("the credit card payment label without a connected card's credit", () => {
  it("counts a checking debit only Pluggy called a card bill payment, and leaves it out once the user says so", () => {
    const { writer, totals, cleanup } = setup([bank("unpaired", -20_000, "05100000")], []);
    try {
      assert.equal(totals().spentCents, 20_000);
      writer.setCategory(["unpaired"], "05100000");
      assert.equal(totals().spentCents, 0);
    } finally {
      cleanup();
    }
  });

  it("still leaves out a card credit labelled as a bill payment, and counts one with any other label", () => {
    const { totals, cleanup } = setup([], [card("labelled", 20_000, "05100000"), card("internal", 7_000, "05060000")]);
    try {
      assert.equal(totals().receivedCents, 7_000);
    } finally {
      cleanup();
    }
  });
});
