import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { TransactionFilter } from "../../src/core/contracts.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";

import { fakeLogger } from "../fakes/fake-logger.ts";
import { tx } from "../fakes/transaction-builder.ts";

const WIDE: TransactionFilter = { accountIds: ["acc-bank", "acc-card"], from: "2000-01-01", to: "2100-01-01" };

const DELIVERY_DOC = "33333333000133";

const ROWS: readonly Transaction[] = [
  tx({ id: "ifood-1", accountId: "acc-bank", localDate: "2026-05-01", categoryId: "11020000" }),
  tx({ id: "ifood-2", accountId: "acc-bank", localDate: "2026-05-02", categoryId: "11020000" }),
  tx({ id: "fuel-doc", accountId: "acc-bank", localDate: "2026-05-03", categoryId: "05000000", document: DELIVERY_DOC }),
];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "cata-subcategory-test-"));
  const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
  let opened = openDatabases(paths);
  const walk = () => {
    const store = createTransactionStore(opened.db, fakeLogger());
    store.replaceAccount("acc-bank", "conn-1", ROWS, null);
    return store;
  };
  const rebuild = () => {
    opened.db.exec("PRAGMA main.user_version = 0");
    opened.db.close();
    opened = openDatabases(paths);
    return walk();
  };
  const cleanup = () => {
    try {
      opened.db.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  };
  return { db: () => opened.db, walk, rebuild, cleanup };
}

function override(db: ReturnType<ReturnType<typeof setup>["db"]>, id: string, category: string): void {
  db.prepare("INSERT INTO userdata.category_overrides (transaction_id, category, created_at) VALUES (?, ?, '2026-12-15')").run(id, category);
}

function manualRule(db: ReturnType<ReturnType<typeof setup>["db"]>, document: string, category: string): void {
  db.prepare("INSERT INTO userdata.counterparty_categories (document, category, origin, created_at) VALUES (?, ?, 'manual', '2026-12-15')").run(document, category);
}

function ids(rows: readonly { readonly id: string }[]): readonly string[] {
  return rows.map((row) => row.id).sort();
}

describe("a correction decides the subcategory", () => {
  it("drops the stale Pluggy leaf when a row is corrected to a group, and both corrections survive a cache rebuild", () => {
    const { db, walk, rebuild, cleanup } = setup();
    try {
      override(db(), "ifood-1", "19000000");
      override(db(), "ifood-2", "19010000");
      manualRule(db(), DELIVERY_DOC, "19050001");

      for (const open of [walk, rebuild]) {
        const store = open();
        const byId = new Map(store.byIds(["ifood-1", "ifood-2", "fuel-doc"]).map((row) => [row.id, row]));
        const corrected = byId.get("ifood-1");
        assert.equal(corrected?.category, "19000000");
        assert.equal(corrected?.categorySrc, "override");
        assert.equal(corrected?.subcategory, null);
        assert.equal(corrected?.categoryId, "11020000", "the Pluggy leaf stays as provenance");

        assert.equal(byId.get("ifood-2")?.category, "19000000");
        assert.equal(byId.get("ifood-2")?.subcategory, "19010000");
        assert.equal(byId.get("fuel-doc")?.category, "19000000");
        assert.equal(byId.get("fuel-doc")?.categorySrc, "counterparty");
        assert.equal(byId.get("fuel-doc")?.subcategory, "19050001");

        assert.deepEqual(ids(store.query({ ...WIDE, categories: ["19010000"] })), ["ifood-2"]);
        assert.deepEqual(ids(store.query({ ...WIDE, categories: ["11020000"] })), []);
        assert.deepEqual(ids(store.query({ ...WIDE, categories: ["19050000"] })), ["fuel-doc"]);
      }
    } finally {
      cleanup();
    }
  });
});
