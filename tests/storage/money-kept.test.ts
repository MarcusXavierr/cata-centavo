import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { aggregate, type Aggregate } from "../../src/core/aggregate.ts";
import type { TransactionFilter } from "../../src/core/contracts.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { createCategoryWriter } from "../../src/storage/categories.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";

import { fakeLogger } from "../fakes/fake-logger.ts";
import { tx } from "../fakes/transaction-builder.ts";

const WIDE: TransactionFilter = { accountIds: ["acc-bank"], from: "2000-01-01", to: "2100-01-01" };
const TODAY = "2026-12-15";
const POT = "TRANSFERENCIA_SALDO_RESERVADO";
const POT_DOC = "55555555000155";

const ROWS: readonly Transaction[] = [
  tx({ id: "invest", accountId: "acc-bank", localDate: "2026-11-01", amountCents: -50_000, categoryId: "03000000" }),
  tx({ id: "transfer", accountId: "acc-bank", localDate: "2026-11-02", amountCents: -8_000, categoryId: "05000000" }),
  tx({ id: "income", accountId: "acc-bank", localDate: "2026-11-03", amountCents: 900, categoryId: "05000000" }),
  tx({ id: "pot", accountId: "acc-bank", localDate: "2026-11-04", amountCents: -6_000, categoryId: "05060000", operationType: POT }),
  tx({ id: "pot-doc", accountId: "acc-bank", localDate: "2026-11-05", amountCents: 3_000, categoryId: "05060000", operationType: POT, document: POT_DOC }),
  tx({ id: "pot-later", accountId: "acc-bank", localDate: "2026-12-20", amountCents: -2_000, categoryId: "05060000", operationType: POT }),
];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "cata-money-kept-test-"));
  const opened = openDatabases({ cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") });
  const store = createTransactionStore(opened.db, fakeLogger());
  store.replaceAccount("acc-bank", "conn-1", ROWS, null);
  const writer = createCategoryWriter(opened.db, { now: () => new Date("2026-12-15T12:00:00.000Z") });
  const cleanup = () => {
    opened.db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { store, writer, cleanup };
}

type Money = { readonly spent: number; readonly received: number; readonly deposited: number; readonly withdrawn: number };

/** What one row adds to each figure, through the real store and the real totals. */
function moneyOf(store: ReturnType<typeof setup>["store"], id: string): Money {
  const result: Aggregate = aggregate(store.query(WIDE).filter((row) => row.id === id), TODAY);
  return { spent: result.spentCents, received: result.receivedCents, deposited: result.saved.depositedCents, withdrawn: result.saved.withdrawnCents };
}

const NOTHING: Money = { spent: 0, received: 0, deposited: 0, withdrawn: 0 };

describe("a correction moves a row in or out of saved", () => {
  it("counts a row corrected out of Investimentos as spending again, in its new group", () => {
    const { store, writer, cleanup } = setup();
    try {
      assert.deepEqual(moneyOf(store, "invest"), { ...NOTHING, deposited: 50_000 });

      writer.setCategory(["invest"], "11000000");

      assert.deepEqual(moneyOf(store, "invest"), { ...NOTHING, spent: 50_000 });
      const food = aggregate(store.query(WIDE), TODAY).groups.find((group) => group.kind === "keyed" && group.key === "11000000");
      assert.equal(food?.spentCents, 50_000);
    } finally {
      cleanup();
    }
  });

  it("saves a row corrected into Investimentos, and counts one corrected to interest as income", () => {
    const { store, writer, cleanup } = setup();
    try {
      writer.setCategory(["transfer"], "03020000");
      writer.setCategory(["income"], "03060000");

      assert.deepEqual(moneyOf(store, "transfer"), { ...NOTHING, deposited: 8_000 });
      assert.deepEqual(moneyOf(store, "income"), { ...NOTHING, received: 900 });
    } finally {
      cleanup();
    }
  });

  it("lets a pot row follow its correction: spending, then an own transfer", () => {
    const { store, writer, cleanup } = setup();
    try {
      assert.deepEqual(moneyOf(store, "pot"), { ...NOTHING, deposited: 6_000 });

      writer.setCategory(["pot"], "11000000");
      assert.deepEqual(moneyOf(store, "pot"), { ...NOTHING, spent: 6_000 });

      writer.setCategory(["pot"], "04000000");
      assert.deepEqual(moneyOf(store, "pot"), NOTHING);
    } finally {
      cleanup();
    }
  });

  it("lets a counterparty correction win over the pot code", () => {
    const { store, writer, cleanup } = setup();
    try {
      assert.deepEqual(moneyOf(store, "pot-doc"), { ...NOTHING, withdrawn: 3_000 });

      writer.setCounterpartyCategory(POT_DOC, "05000000");

      assert.deepEqual(moneyOf(store, "pot-doc"), { ...NOTHING, received: 3_000 });
    } finally {
      cleanup();
    }
  });

  it("keeps a future pot row in upcoming, not in saved", () => {
    const { store, cleanup } = setup();
    try {
      const result = aggregate(store.query(WIDE).filter((row) => row.id === "pot-later"), TODAY);

      assert.deepEqual(result.saved, { depositedCents: 0, withdrawnCents: 0 });
      assert.deepEqual(result.upcoming, { totalCents: -2_000, count: 1 });
    } finally {
      cleanup();
    }
  });
});
