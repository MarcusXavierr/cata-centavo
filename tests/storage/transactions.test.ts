import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CategoryFilterValue, Logger, TransactionFilter } from "../../src/core/contracts.ts";

import { openDatabase } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { tx } from "../fakes/transaction-builder.ts";

/** Ten rows chosen so each filter selects a disjoint, named subset. */
const SEED = [
  tx({ id: "jun-1", accountId: "acc-bank", localDate: "2026-06-01", amountCents: -1_000, categoryId: "05020000" }),
  tx({ id: "jun-30", accountId: "acc-bank", localDate: "2026-06-30", amountCents: -2_000, categoryId: "05020000" }),
  tx({ id: "may", accountId: "acc-bank", localDate: "2026-05-31", amountCents: -3_000, categoryId: "05020000" }),
  tx({ id: "jul", accountId: "acc-bank", localDate: "2026-07-01", amountCents: -4_000, categoryId: "05020000" }),
  tx({ id: "food", accountId: "acc-bank", localDate: "2026-05-10", amountCents: -6_000, categoryId: "11000000" }),
  tx({ id: "income", accountId: "acc-bank", localDate: "2026-05-11", amountCents: 9_000, categoryId: "01000000" }),
  tx({ id: "card", accountId: "acc-card", localDate: "2026-05-12", amountCents: -8_000, categoryId: "09000000", accountType: "CREDIT", accountSubtype: "CREDIT_CARD" }),
  tx({ id: "ifood", accountId: "acc-bank", localDate: "2026-04-01", amountCents: -500, categoryId: "11000000", descriptionNorm: "IFOOD *RESTAURANTE" }),
  tx({ id: "pix-doc", accountId: "acc-bank", localDate: "2026-04-02", amountCents: -700, categoryId: "05020000", descriptionNorm: "PIX ENVIADO", document: "12345678000190" }),
  tx({ id: "digits-in-text", accountId: "acc-bank", localDate: "2026-04-03", amountCents: -900, categoryId: "05020000", descriptionNorm: "BOLETO 12345678000190" }),
];

const WIDE_FILTER: TransactionFilter = { accountIds: ["acc-bank", "acc-card"], from: "2000-01-01", to: "2100-01-01" };

function storeAndDbFor(log: Logger = fakeLogger()) {
  const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
  return { store: createTransactionStore(db, log), db };
}

function storeFor(log: Logger = fakeLogger()) {
  return storeAndDbFor(log).store;
}


function seededStore() {
  const store = storeFor();
  store.replaceAccount("acc-bank", "conn-1", SEED.filter((row) => row.accountId === "acc-bank"), null);
  store.replaceAccount("acc-card", "conn-1", SEED.filter((row) => row.accountId === "acc-card"), null);
  return store;
}

function filterFor(accountIds: readonly string[]): TransactionFilter {
  return { ...WIDE_FILTER, accountIds };
}

function idsOf(rows: readonly { readonly id: string }[]): readonly string[] {
  return rows.map((row) => row.id);
}

describe("replaceAccount", () => {
  it("deletes rows the walk no longer reports", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a" }), tx({ id: "b" })], "2026-07-26T12:00:00.000Z");

    const deleted = store.replaceAccount("acc-1", "conn-1", [tx({ id: "a" })], "2026-07-27T12:00:00.000Z");

    assert.equal(deleted, 1);
    assert.deepEqual(idsOf(store.query(filterFor(["acc-1"]))), ["a"]);
  });

  it("reports zero deleted rows when a walk converges without removals", () => {
    const store = storeFor();

    assert.equal(store.replaceAccount("acc-1", "conn-1", [tx({ id: "a" })], null), 0);
  });

  it("does not touch another account's rows", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a", accountId: "acc-1" })], null);
    store.replaceAccount("acc-2", "conn-1", [tx({ id: "b", accountId: "acc-2" })], null);

    store.replaceAccount("acc-1", "conn-1", [], null);

    assert.equal(store.query(filterFor(["acc-2"])).length, 1);
  });

  it("is idempotent", () => {
    const store = storeFor();
    const rows = [tx({ id: "a" }), tx({ id: "b" })];

    store.replaceAccount("acc-1", "conn-1", rows, null);
    store.replaceAccount("acc-1", "conn-1", rows, null);

    assert.equal(store.query(filterFor(["acc-1"])).length, 2);
  });

  it("updates a row whose amount changed between walks", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a", amountCents: -1_000 })], null);

    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a", amountCents: -1_500 })], null);

    assert.equal(store.query(filterFor(["acc-1"]))[0]?.amountCents, -1_500);
  });

  it("rolls back and leaves the previous state when a row is rejected", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a" })], null);

    assert.throws(() => store.replaceAccount("acc-1", "conn-1", [tx({ id: "b", localDate: null as never })], null));
    assert.deepEqual(idsOf(store.query(filterFor(["acc-1"]))), ["a"]);

    store.replaceAccount("acc-1", "conn-1", [tx({ id: "c" })], null);
    assert.deepEqual(idsOf(store.query(filterFor(["acc-1"]))), ["c"]);
  });

  it("round-trips every field, including the detail columns", () => {
    const store = storeFor();
    const row = tx({ id: "a", mcc: "5814", billId: "bill-1", billForecastDate: "2026-09", instalmentNumber: 3, instalmentTotal: 12, document: "12345678900", counterpartyName: "MARIA", paymentMethod: "PIX", originalAmountCents: -2_000, originalCurrency: "USD", purchaseDate: "2026-04-20", operationType: "TRANSFERENCIA_SALDO_RESERVADO", descriptionRaw: "VINDI*EXEMPLO COM 01/03", cardLastFour: "0042", merchantBusinessName: "EXEMPLO COMERCIO LTDA", merchantCnpj: "12345678000195", merchantCnae: "4711302" });

    store.replaceAccount("acc-1", "conn-1", [row], null);

    assert.deepEqual(store.query(filterFor(["acc-1"]))[0], {
      ...row,
      category: "01000000",
      categorySrc: "pluggy",
      subcategory: null,
    });
  });

  it("re-reads bill_forecast_date after an upsert of the same id", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "t-1", billForecastDate: null })], null);
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "t-1", billForecastDate: "2026-09" })], null);

    assert.equal(store.query(filterFor(["acc-1"]))[0]?.billForecastDate, "2026-09");
  });

  it("re-reads the operation code after an upsert of the same id, by id and by query", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "t-1", operationType: "PIX" })], null);
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "t-1", operationType: "TRANSFERENCIA_SALDO_RESERVADO" })], null);

    assert.equal(store.query(filterFor(["acc-1"]))[0]?.operationType, "TRANSFERENCIA_SALDO_RESERVADO");
    assert.equal(store.byIds(["t-1"])[0]?.operationType, "TRANSFERENCIA_SALDO_RESERVADO");
  });

  it("re-reads the identity fields after an upsert of the same id, by id and by query", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "t-1" })], null);
    const identity = { descriptionRaw: "VINDI*EXEMPLO COM 01/03", cardLastFour: "7781", merchantBusinessName: "EXEMPLO COMERCIO LTDA", merchantCnpj: "12345678000195", merchantCnae: "4711302" };
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "t-1", ...identity })], null);

    for (const read of [store.query(filterFor(["acc-1"]))[0], store.byIds(["t-1"])[0]]) {
      assert.deepEqual({
        descriptionRaw: read?.descriptionRaw,
        cardLastFour: read?.cardLastFour,
        merchantBusinessName: read?.merchantBusinessName,
        merchantCnpj: read?.merchantCnpj,
        merchantCnae: read?.merchantCnae,
      }, identity);
    }
  });

  it("reads a row without an operation code back as null", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "t-1" })], null);

    assert.equal(store.byIds(["t-1"])[0]?.operationType, null);
  });

});

describe("syncedLastUpdatedAt", () => {
  it("is undefined before the first walk", () => {
    assert.equal(storeFor().syncedLastUpdatedAt("acc-1"), undefined);
  });

  const FRESHNESS_CASES: readonly { readonly name: string; readonly stamp: string | null }[] = [
    { name: "a known update time round-trips", stamp: "2026-07-26T12:00:00.000Z" },
    { name: "an unknown update time is stored as null, not absent", stamp: null },
  ];

  for (const { name, stamp } of FRESHNESS_CASES) {
    it(name, () => {
      const store = storeFor();
      store.replaceAccount("acc-1", "conn-1", [], stamp);
      assert.equal(store.syncedLastUpdatedAt("acc-1"), stamp);
    });
  }
});

describe("query", () => {
  const QUERY_CASES: readonly { readonly name: string; readonly filter: Partial<TransactionFilter>; readonly ids: readonly string[] }[] = [
    { name: "bounds the range inclusively at both ends", filter: { from: "2026-06-01", to: "2026-06-30" }, ids: ["jun-30", "jun-1"] },
    { name: "filters by several categories", filter: { categories: ["11000000", "01000000"] }, ids: ["income", "food", "ifood"] },

    { name: "filters by minimum signed amount", filter: { minAmountCents: -5_000 }, ids: ["jul", "jun-30", "jun-1", "may", "income", "digits-in-text", "pix-doc", "ifood"] },
    { name: "filters by maximum signed amount", filter: { maxAmountCents: -5_000 }, ids: ["card", "food"] },
    { name: "filters by account type", filter: { accountType: "CREDIT" }, ids: ["card"] },
    { name: "filters by account subtype", filter: { accountSubtype: "CREDIT_CARD" }, ids: ["card"] },
    { name: "filters by account id", filter: { accountIds: ["acc-card"] }, ids: ["card"] },
    { name: "combines filters with AND", filter: { accountType: "CREDIT", categories: ["11000000"] }, ids: [] },
    { name: "filters by normalized description substring", filter: { search: { kind: "text", term: "IFOOD" } }, ids: ["ifood"] },
    { name: "a document search ignores a description containing the same digits", filter: { search: { kind: "document", document: "12345678000190" } }, ids: ["pix-doc"] },
    { name: "a text search reaches digits inside a description", filter: { search: { kind: "text", term: "12345678000190" } }, ids: ["digits-in-text"] },
    { name: "returns an undated account's rows outside the range and still bounds the others", filter: { from: "2026-06-01", to: "2026-06-30", undatedAccountIds: ["acc-card"] }, ids: ["jun-30", "jun-1", "card"] },
    { name: "an empty undated list bounds every account", filter: { from: "2026-06-01", to: "2026-06-30", undatedAccountIds: [] }, ids: ["jun-30", "jun-1"] },
    { name: "the other filters still apply to an undated account", filter: { from: "2026-06-01", to: "2026-06-30", undatedAccountIds: ["acc-card"], accountType: "BANK" }, ids: ["jun-30", "jun-1"] },
    { name: "an undated account outside accountIds is not read", filter: { accountIds: ["acc-bank"], from: "2026-06-01", to: "2026-06-30", undatedAccountIds: ["acc-card"] }, ids: ["jun-30", "jun-1"] },
  ];

  for (const { name, filter, ids } of QUERY_CASES) {
    it(name, () => {
      assert.deepEqual(idsOf(seededStore().query({ ...WIDE_FILTER, ...filter })), ids);
    });
  }

  it("returns no rows for an empty account filter", () => {
    assert.deepEqual(seededStore().query({ ...WIDE_FILTER, accountIds: [] }), []);
  });

  it("returns no rows for an explicitly empty category filter", () => {
    assert.deepEqual(seededStore().query({ ...WIDE_FILTER, categories: [] }), []);
  });

  it("orders by date descending and breaks ties on id descending", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "b", localDate: "2026-06-01" }), tx({ id: "a", localDate: "2026-06-01" }), tx({ id: "c", localDate: "2026-06-02" })], null);

    assert.deepEqual(idsOf(store.query(filterFor(["acc-1"]))), ["c", "b", "a"]);
  });

  it("pages with a keyset without repeating or skipping a row", () => {
    const store = seededStore();
    const first = store.query({ ...WIDE_FILTER, limit: 3 });
    const last = first.at(-1);
    assert.ok(last);

    const second = store.query({ ...WIDE_FILTER, limit: 3, after: { localDate: last.localDate, id: last.id } });

    assert.equal(new Set([...idsOf(first), ...idsOf(second)]).size, 6);
  });
});


describe("query by a category below a group", () => {
  const ROWS = [
    tx({ id: "uber-1", accountId: "acc-card", localDate: "2026-05-03", categoryId: "19010000" }),
    tx({ id: "uber-2", accountId: "acc-card", localDate: "2026-05-02", categoryId: "19010000" }),
    tx({ id: "uber-3", accountId: "acc-card", localDate: "2026-05-01", categoryId: "19010000" }),
    tx({ id: "fuel", accountId: "acc-card", localDate: "2026-05-04", categoryId: "19050001" }),
    tx({ id: "transport", accountId: "acc-card", localDate: "2026-05-05", categoryId: "19000000" }),
    tx({ id: "unknown", accountId: "acc-card", localDate: "2026-05-06", categoryId: null }),
    tx({ id: "food", accountId: "acc-card", localDate: "2026-05-07", categoryId: "11020000" }),
  ];

  function subStore() {
    const store = storeFor();
    store.replaceAccount("acc-card", "conn-1", ROWS, null);
    return store;
  }

  const CASES: readonly { readonly name: string; readonly categories: readonly CategoryFilterValue[]; readonly ids: readonly string[] }[] = [
    { name: "a subcategory matches only its own rows", categories: ["19010000"], ids: ["uber-1", "uber-2", "uber-3"] },
    { name: "an intermediate id matches the rows below it", categories: ["19050000"], ids: ["fuel"] },
    { name: "a group still matches everything under it", categories: ["19000000"], ids: ["transport", "fuel", "uber-1", "uber-2", "uber-3"] },
    { name: "\"none\" and a subcategory are OR-ed", categories: ["none", "19010000"], ids: ["unknown", "uber-1", "uber-2", "uber-3"] },
    { name: "a group and a subcategory of another group are OR-ed", categories: ["11000000", "19050001"], ids: ["food", "fuel"] },
  ];

  for (const { name, categories, ids } of CASES) {
    it(name, () => {
      assert.deepEqual(idsOf(subStore().query({ ...WIDE_FILTER, categories })), ids);
    });
  }

  it("pages a subcategory filter in SQL without repeating or skipping a row", () => {
    const store = subStore();
    const first = store.query({ ...WIDE_FILTER, categories: ["19010000"], limit: 2 });
    const last = first.at(-1);
    assert.ok(last);
    const second = store.query({ ...WIDE_FILTER, categories: ["19010000"], limit: 2, after: { localDate: last.localDate, id: last.id } });

    assert.deepEqual([...idsOf(first), ...idsOf(second)], ["uber-1", "uber-2", "uber-3"]);
  });
});

describe("byIds", () => {
  it("returns the requested rows and handles an empty request", () => {
    const store = seededStore();

    assert.deepEqual(idsOf(store.byIds(["food", "card"])), ["card", "food"]);
    assert.deepEqual(store.byIds([]), []);
  });
});

describe("cardRows", () => {
  it("returns rows outside any date window, ordered oldest first", () => {
    const store = storeFor();
    store.replaceAccount("card-1", "conn-1", [
      tx({ id: "future", accountId: "card-1", localDate: "2026-11-25" }),
      tx({ id: "past", accountId: "card-1", localDate: "2025-07-31" }),
    ], null);
    store.replaceAccount("card-2", "conn-1", [tx({ id: "other", accountId: "card-2" })], null);

    assert.deepEqual(idsOf(store.cardRows("card-1")), ["past", "future"]);
  });
});

describe("dataThrough", () => {
  it("reports where the data stops, ignoring future instalments", () => {
    const store = storeFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "past", localDate: "2026-07-08" }), tx({ id: "future", localDate: "2026-10-01" })], null);

    assert.equal(store.dataThrough(["acc-1"], "2026-07-26").get("conn-1"), "2026-07-08");
  });

  it("omits a connection with no cached rows rather than reporting a false date", () => {
    assert.equal(storeFor().dataThrough(["acc-1"], "2026-07-26").size, 0);
  });

  it("returns no connections for an empty account list", () => {
    assert.equal(seededStore().dataThrough([], "2026-07-26").size, 0);
  });
});

describe("top_category_id write-time roll-up", () => {
  it("stores the top-level ancestor of the leaf Pluggy sent", () => {
    const { store, db } = storeAndDbFor();
    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a", categoryId: "11010000" })], null);

    const row = db.prepare("SELECT top_category_id FROM transactions WHERE id = 'a'").get();
    assert.equal(row?.["top_category_id"], "11000000");
  });

  it("keeps the leaf and warns when the tree does not know it, instead of failing the walk", () => {
    const log = fakeLogger();
    const { store, db } = storeAndDbFor(log);

    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a", categoryId: "77770000" })], null);

    const row = db.prepare("SELECT category_id, top_category_id FROM transactions WHERE id = 'a'").get();
    assert.equal(row?.["category_id"], "77770000");
    assert.equal(row?.["top_category_id"], null);
    assert.ok(log.lines.some((line) => line.level === "warn" && line.message.includes("category")));
  });

  it("stores no top-level category for an uncategorized row", () => {
    const { store, db } = storeAndDbFor();

    store.replaceAccount("acc-1", "conn-1", [tx({ id: "a", categoryId: null })], null);

    const row = db.prepare("SELECT category_id, top_category_id FROM transactions WHERE id = 'a'").get();
    assert.equal(row?.["category_id"], null);
    assert.equal(row?.["top_category_id"], null);
  });
});
