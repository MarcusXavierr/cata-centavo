import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { MCC_CATEGORIES } from "../../src/core/mcc.ts";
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

describe("DATA_MIGRATIONS", () => {
  it("creates the five tables the derivation reads", () => {
    const db = openDatabase({ path: ":memory:", migrations: DATA_MIGRATIONS, policy: "migrate" });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => String(r["name"]));
    assert.deepEqual(tables, ["card_closing_day", "category_overrides", "category_snapshot", "counterparty_categories", "owner_documents"]);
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

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 4);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transactions").get()?.["n"], 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM transaction_sync").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates a data file at 2 to 3 and keeps the user's corrections", () => {
    const { dir, path } = scratch();
    try {
      stampAt(path("data.db"), DATA_MIGRATIONS, 2, `
        INSERT INTO category_overrides (transaction_id, category, created_at) VALUES ('t-1', '07000000', '2026-06-01T12:00:00.000Z');
      `);

      const db = openDatabase({ path: path("data.db"), migrations: DATA_MIGRATIONS, policy: "migrate" });

      assert.equal(db.prepare("PRAGMA user_version").get()?.["user_version"], 3);
      assert.deepEqual({ ...db.prepare("SELECT transaction_id, category FROM category_overrides").get() }, { transaction_id: "t-1", category: "07000000" });
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM owner_documents").get()?.["n"], 0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
