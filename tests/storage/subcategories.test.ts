import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { aggregate, type Aggregate } from "../../src/core/aggregate.ts";
import { markBillPayments } from "../../src/core/bill-payment.ts";
import type { TransactionFilter } from "../../src/core/contracts.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { createCategoryWriter } from "../../src/storage/categories.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";

import { fakeLogger } from "../fakes/fake-logger.ts";
import { tx } from "../fakes/transaction-builder.ts";

const WIDE: TransactionFilter = { accountIds: ["acc-bank", "acc-card"], from: "2000-01-01", to: "2100-01-01" };

const DELIVERY_DOC = "33333333000133";
const BILL_DOC = "44444444000144";
const TODAY = "2026-12-15";

const ROWS: readonly Transaction[] = [
  tx({ id: "ifood-1", accountId: "acc-bank", localDate: "2026-05-01", categoryId: "11020000" }),
  tx({ id: "ifood-2", accountId: "acc-bank", localDate: "2026-05-02", categoryId: "11020000" }),
  tx({ id: "fuel-doc", accountId: "acc-bank", localDate: "2026-05-03", categoryId: "05000000", document: DELIVERY_DOC }),
  tx({ id: "card-bill", accountId: "acc-bank", localDate: "2026-05-04", amountCents: -50_000, categoryId: "05100000" }),
  tx({ id: "transfer", accountId: "acc-bank", localDate: "2026-05-06", amountCents: -7_000, categoryId: "05000000" }),
  tx({ id: "bill-by-doc", accountId: "acc-bank", localDate: "2026-05-07", amountCents: -3_000, categoryId: "05000000", document: BILL_DOC }),
];

/** The card `card-bill` pays, and a card credit only the label calls a bill payment. */
const CARD_ROWS: readonly Transaction[] = [
  tx({ id: "card-bill-in", accountId: "acc-card", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-05-04", amountCents: 50_000, categoryId: "05100000" }),
  tx({ id: "card-bill-2", accountId: "acc-card", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-05-05", amountCents: 40_000, categoryId: "05100000" }),
];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "cata-subcategory-test-"));
  const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
  let opened = openDatabases(paths);
  const walk = () => {
    const store = createTransactionStore(opened.db, fakeLogger());
    store.replaceAccount("acc-bank", "conn-1", ROWS, null);
    store.replaceAccount("acc-card", "conn-1", CARD_ROWS, null);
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
  const writer = () => createCategoryWriter(opened.db, { now: () => new Date("2026-12-15T12:00:00.000Z") });
  const bare = () => {
    const store = createTransactionStore(opened.db, fakeLogger());
    store.replaceAccount("acc-bank", "conn-1", ROWS.map((row) => ({ ...row, categoryId: null })), "2");
    store.replaceAccount("acc-card", "conn-1", CARD_ROWS.map((row) => ({ ...row, categoryId: null })), "2");
    return store;
  };
  return { db: () => opened.db, walk, rebuild, writer, bare, cleanup };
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

describe("the category writer at any depth", () => {
  it("corrects a delivery row to the Transportation group or to ride-hailing, and both survive a cache rebuild", () => {
    const { walk, rebuild, writer, cleanup } = setup();
    try {
      walk();
      writer().setCategory(["ifood-1"], "19000000");
      writer().setCategory(["ifood-2"], "19010000");
      const { affected } = writer().setCounterpartyCategory(DELIVERY_DOC, "19050001");
      assert.equal(affected, 1);

      for (const open of [walk, rebuild]) {
        const store = open();
        const byId = new Map(store.byIds(["ifood-1", "ifood-2", "fuel-doc"]).map((row) => [row.id, row]));
        assert.equal(byId.get("ifood-1")?.category, "19000000");
        assert.equal(byId.get("ifood-1")?.subcategory, null);
        assert.equal(byId.get("ifood-2")?.subcategory, "19010000");
        assert.equal(byId.get("fuel-doc")?.subcategory, "19050001");
        assert.deepEqual(ids(store.query({ ...WIDE, categories: ["19010000"] })), ["ifood-2"]);
        assert.deepEqual(ids(store.query({ ...WIDE, categories: ["19050000"] })), ["fuel-doc"]);
      }
    } finally {
      cleanup();
    }
  });
});

/** One row's totals, with the bill payments stamped over every row the way the spending read does (ADR-0018). */
function totalsOf(store: ReturnType<ReturnType<typeof setup>["walk"]>, id: string): Aggregate {
  const rows = store.query(WIDE);
  return aggregate(markBillPayments(rows, rows, [], TODAY).filter((row) => row.id === id), TODAY);
}

function spentOn(store: ReturnType<ReturnType<typeof setup>["walk"]>, id: string): number {
  return totalsOf(store, id).spentCents;
}

describe("the card-bill exclusion follows the resolved subcategory", () => {
  it("excludes an uncorrected credit card payment, as before", () => {
    const { walk, cleanup } = setup();
    try {
      assert.equal(spentOn(walk(), "card-bill"), 0);
    } finally {
      cleanup();
    }
  });

  it("counts a credit card payment the user corrected to another category as spending", () => {
    const { walk, writer, cleanup } = setup();
    try {
      walk();
      writer().setCategory(["card-bill"], "11000000");
      const store = walk();

      assert.equal(spentOn(store, "card-bill"), 50_000);
      const food = aggregate(store.query({ ...WIDE, categories: ["11000000"] }), TODAY);
      assert.deepEqual(food.groups.map((group) => [group.kind === "keyed" && group.key, group.spentCents]), [["11000000", 52_000]]);
    } finally {
      cleanup();
    }
  });

  it("excludes a row corrected to credit card payment", () => {
    const { walk, writer, cleanup } = setup();
    try {
      walk();
      assert.equal(spentOn(walk(), "transfer"), 7_000);
      writer().setCategory(["transfer"], "05100000");

      assert.equal(spentOn(walk(), "transfer"), 0);
    } finally {
      cleanup();
    }
  });

  it("excludes the rows of a counterparty corrected to credit card payment", () => {
    const { walk, writer, cleanup } = setup();
    try {
      walk();
      writer().setCounterpartyCategory(BILL_DOC, "05100000");

      assert.equal(spentOn(walk(), "bill-by-doc"), 0);
    } finally {
      cleanup();
    }
  });

  it("still excludes an uncorrected credit card payment once only the snapshot remembers it", () => {
    const { walk, bare, cleanup } = setup();
    try {
      walk();
      const store = bare();

      assert.equal(store.byIds(["card-bill-2"])[0]?.subcategory, "05100000");
      assert.equal(totalsOf(store, "card-bill-2").receivedCents, 0, "the card side keeps the label");
    } finally {
      cleanup();
    }
  });
});
