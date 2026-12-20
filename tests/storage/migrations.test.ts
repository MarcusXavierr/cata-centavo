import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { MCC_CATEGORIES } from "../../src/core/mcc.ts";
import { ancestorsOf } from "../../src/core/taxonomy.ts";
import { TAXONOMY } from "../../src/core/taxonomy-tree.ts";
import { openDatabase } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS, DATA_MIGRATIONS } from "../../src/storage/migrations.ts";

describe("CACHE_MIGRATIONS", () => {
  it("seeds one row per MCC mapping", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const rows = db.prepare("SELECT mcc, category, samples, agreeing FROM mcc_categories ORDER BY mcc").all();
    assert.equal(rows.length, MCC_CATEGORIES.length);
    db.close();
  });

  it("seeds the MCC as the text form the mapper writes", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const row = db.prepare("SELECT category FROM mcc_categories WHERE mcc = '780'").get();
    assert.equal(row?.["category"], "05000000");
    db.close();
  });
});

describe("the category tree seed", () => {
  it("seeds one roll-up row per tree id", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM category_rollup").get()?.["n"], TAXONOMY.length);
    assert.equal(db.prepare("SELECT top_id FROM category_rollup WHERE id = '19050001'").get()?.["top_id"], "19000000");
    assert.equal(db.prepare("SELECT top_id FROM category_rollup WHERE id = '11000000'").get()?.["top_id"], "11000000");
    db.close();
  });

  it("seeds every id with itself and each of its ancestors", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const ancestors = db
      .prepare("SELECT ancestor_id FROM category_ancestors WHERE id = '19050001' ORDER BY ancestor_id")
      .all()
      .map((row) => String(row["ancestor_id"]));
    assert.deepEqual(ancestors, ["19000000", "19050000", "19050001"]);
    const total = TAXONOMY.reduce((sum, entry) => sum + ancestorsOf(entry.id).length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM category_ancestors").get()?.["n"], total);
    db.close();
  });

  it("seeds the MCC table's subcategories", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const ride = db.prepare("SELECT category, subcategory, subcategory_agreeing FROM mcc_categories WHERE mcc = '4121'").get();
    assert.deepEqual({ ...ride }, { category: "19000000", subcategory: "19010000", subcategory_agreeing: 283 });
    const stays = db.prepare("SELECT subcategory, subcategory_agreeing FROM mcc_categories WHERE mcc = '5411'").get();
    assert.deepEqual({ ...stays }, { subcategory: null, subcategory_agreeing: null });
    const descended = db.prepare("SELECT COUNT(*) AS n FROM mcc_categories WHERE subcategory IS NOT NULL").get()?.["n"];
    assert.equal(descended, MCC_CATEGORIES.filter((entry) => entry.subcategory !== undefined).length);
    db.close();
  });

  it("rebuilds a cache stamped at the previous version so the tree tables appear", () => {
    const dir = mkdtempSync(join(tmpdir(), "cata-migrations-test-"));
    const path = join(dir, "cache.db");
    try {
      const previous = CACHE_MIGRATIONS.slice(0, -1);
      assert.deepEqual([previous.at(-1)?.to, CACHE_MIGRATIONS.at(-1)?.to], [7, 8]);
      openDatabase({ path, migrations: previous, policy: "rebuild" }).close();
      const db = openDatabase({ path, migrations: CACHE_MIGRATIONS, policy: "rebuild" });
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM category_rollup").get()?.["n"], TAXONOMY.length);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mcc_categories").get()?.["n"], MCC_CATEGORIES.length);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("DATA_MIGRATIONS", () => {
  it("creates the eight tables the user's data lives in", () => {
    const db = openDatabase({ path: ":memory:", migrations: DATA_MIGRATIONS, policy: "migrate" });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => String(r["name"]));
    assert.deepEqual(tables, ["card_closing_day", "category_overrides", "category_snapshot", "counterparty_categories", "named_card_members", "named_cards", "owner_documents", "spending_groups"]);
    db.close();
  });

  it("gives an in-memory cache an attached spending_groups table whose name_key is unique", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const insert = db.prepare(`INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
      VALUES (?, ?, 'delivery', 'p', '{}', NULL, 'now', 'now')`);
    insert.run("grp_a", "Delivery");
    assert.throws(() => insert.run("grp_b", "delivery"), /UNIQUE/u);
    db.close();
  });

  it("migrates a data file at 3 to the latest version and keeps the user's closing days", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("data.db"), DATA_MIGRATIONS, 3, `
        INSERT INTO card_closing_day (account_id, day, created_at, updated_at) VALUES ('card-1', 8, '2026-06-01T12:00:00.000Z', '2026-06-01T12:00:00.000Z');
      `);

      const db = openDatabase({ path: path("data.db"), migrations: DATA_MIGRATIONS, policy: "migrate" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 5);
      assert.deepEqual({ ...db.prepare("SELECT account_id, day FROM card_closing_day").get() }, { account_id: "card-1", day: 8 });
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM spending_groups").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("DATA migration 5: named cards", () => {
  it("migrates a data file at 4 to 5 and keeps the spending groups, corrections and closing days", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("data.db"), DATA_MIGRATIONS, 4, `
        INSERT INTO spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
          VALUES ('grp_aaaaaaaaaaaa', 'Delivery', 'delivery', 'p', '{"any":[{"regex":"ifood"}]}', 30000, 'then', 'then');
        INSERT INTO category_overrides (transaction_id, category, created_at) VALUES ('t-1', '07000000', 'then');
        INSERT INTO card_closing_day (account_id, day, created_at, updated_at) VALUES ('card-1', 8, 'then', 'then');
      `);

      const db = openDatabase({ path: path("data.db"), migrations: DATA_MIGRATIONS, policy: "migrate" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 5);
      assert.deepEqual({ ...db.prepare("SELECT id, name, match_json, monthly_limit_cents FROM spending_groups").get() }, { id: "grp_aaaaaaaaaaaa", name: "Delivery", match_json: '{"any":[{"regex":"ifood"}]}', monthly_limit_cents: 30000 });
      assert.deepEqual({ ...db.prepare("SELECT transaction_id, category FROM category_overrides").get() }, { transaction_id: "t-1", category: "07000000" });
      assert.deepEqual({ ...db.prepare("SELECT account_id, day FROM card_closing_day").get() }, { account_id: "card-1", day: 8 });
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM named_cards").get()?.["n"], 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM named_card_members").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives an in-memory cache both tables under userdata, with a unique name key and one owner per card number", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const card = db.prepare("INSERT INTO userdata.named_cards (id, name, name_key, type, created_at, updated_at) VALUES (?, ?, 'cartao da ana', 'adicional', 'now', 'now')");
    card.run("card_aaaaaaaaaaaa", "Cartão da Ana");
    assert.throws(() => card.run("card_bbbbbbbbbbbb", "cartao da ana"), /UNIQUE/u);
    const member = db.prepare("INSERT INTO userdata.named_card_members (account_id, last_four, card_id) VALUES ('card-a', '2222', ?)");
    member.run("card_aaaaaaaaaaaa");
    assert.throws(() => member.run("card_bbbbbbbbbbbb"), /UNIQUE|PRIMARY KEY/u);
    db.close();
  });
});

function scratch(): { readonly dir: string; readonly path: (name: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), "cata-centavo-migrations-"));
  return { dir, path: (name) => join(dir, name) };
}

function stampAt(path: string, migrations: typeof CACHE_MIGRATIONS, version: number, extra: string): void {
  const raw = new DatabaseSync(path);
  for (const migration of migrations.filter((entry) => entry.to <= version)) {
    raw.exec(migration.up);
  }
  raw.exec(extra);
  raw.exec(`PRAGMA user_version = ${version}`);
  raw.close();
}

describe("the cache keeps Pluggy's operation code", () => {
  it("gives a fresh cache an operation_type column", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const columns = db.prepare("PRAGMA table_info(transactions)").all().map((row) => String(row["name"]));
    assert.ok(columns.includes("operation_type"));
    db.close();
  });

  it("rebuilds a cache stamped at 5: no rows and no sync stamps, so the next load fetches the code", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("cache.db"), CACHE_MIGRATIONS, 5, `
        INSERT INTO transactions (id, account_id, connection_id, account_type, occurred_at, local_date, amount_cents, currency, description, description_norm)
          VALUES ('t-1', 'acc-1', 'conn-1', 'BANK', '2026-06-01T12:00:00.000Z', '2026-06-01', -5000, 'BRL', 'DINHEIRO RESERVADO', 'DINHEIRO RESERVADO');
        INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-1', 'conn-1', '2026-06-01T12:00:00.000Z');
      `);

      const db = openDatabase({ path: path("cache.db"), migrations: CACHE_MIGRATIONS, policy: "rebuild" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 8);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get()?.["n"], 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transaction_sync").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the cache keeps a transaction's identity", () => {
  const IDENTITY_COLUMNS = ["description_raw", "card_last_four", "merchant_business_name", "merchant_cnpj", "merchant_cnae"];

  it("gives a fresh cache the five columns", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const columns = db.prepare("PRAGMA table_info(transactions)").all().map((row) => String(row["name"]));
    for (const column of IDENTITY_COLUMNS) {
      assert.ok(columns.includes(column), column);
    }
    db.close();
  });

  it("rebuilds a cache stamped at 6: no rows and no sync stamps, so the next load fetches the identity", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("cache.db"), CACHE_MIGRATIONS, 6, `
        INSERT INTO transactions (id, account_id, connection_id, account_type, occurred_at, local_date, amount_cents, currency, description, description_norm, operation_type)
          VALUES ('t-1', 'acc-card', 'conn-1', 'CREDIT', '2026-06-01T12:00:00.000Z', '2026-06-01', -5000, 'BRL', 'VINDI *EXEMPLO', 'VINDI EXEMPLO', NULL);
        INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-card', 'conn-1', '2026-06-01T12:00:00.000Z');
      `);

      const db = openDatabase({ path: path("cache.db"), migrations: CACHE_MIGRATIONS, policy: "rebuild" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 8);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get()?.["n"], 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transaction_sync").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("credits changed meaning (payer, not receiver)", () => {
  it("rebuilds a cache stamped at 3: no rows and no sync stamps, so the next load walks again", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("cache.db"), CACHE_MIGRATIONS, 3, `
        INSERT INTO transactions (id, account_id, connection_id, account_type, occurred_at, local_date, amount_cents, currency, description, description_norm, document)
          VALUES ('t-1', 'acc-1', 'conn-1', 'BANK', '2026-06-01T12:00:00.000Z', '2026-06-01', 5000, 'BRL', 'PIX RECEBIDO', 'PIX RECEBIDO', '12345678909');
        INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-1', 'conn-1', '2026-06-01T12:00:00.000Z');
      `);

      const db = openDatabase({ path: path("cache.db"), migrations: CACHE_MIGRATIONS, policy: "rebuild" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 8);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get()?.["n"], 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transaction_sync").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates a data file at 2 to the latest version and keeps the user's corrections", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("data.db"), DATA_MIGRATIONS, 2, `
        INSERT INTO category_overrides (transaction_id, category, created_at) VALUES ('t-1', '07000000', '2026-06-01T12:00:00.000Z');
      `);

      const db = openDatabase({ path: path("data.db"), migrations: DATA_MIGRATIONS, policy: "migrate" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 5);
      assert.deepEqual({ ...db.prepare("SELECT transaction_id, category FROM category_overrides").get() }, { transaction_id: "t-1", category: "07000000" });
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_documents").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the cache keeps each card's bills", () => {
  it("gives a fresh cache the bills, their payments and their own sync stamp", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row["name"]));
    for (const table of ["bills", "bill_payments", "bill_sync"]) {
      assert.ok(tables.includes(table), table);
    }
    db.close();
  });

  it("rebuilds a cache stamped at 7: no rows and no stamps, so the next load fetches transactions and bills", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("cache.db"), CACHE_MIGRATIONS, 7, `
        INSERT INTO transactions (id, account_id, connection_id, account_type, occurred_at, local_date, amount_cents, currency, description, description_norm)
          VALUES ('t-1', 'acc-card', 'conn-1', 'CREDIT', '2026-06-01T12:00:00.000Z', '2026-06-01', 5000, 'BRL', 'PAGAMENTO RECEBIDO', 'PAGAMENTO RECEBIDO');
        INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-card', 'conn-1', '2026-06-01T12:00:00.000Z');
      `);

      const db = openDatabase({ path: path("cache.db"), migrations: CACHE_MIGRATIONS, policy: "rebuild" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 8);
      for (const table of ["transactions", "transaction_sync", "bills", "bill_payments", "bill_sync"]) {
        assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"], 0, table);
      }
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
