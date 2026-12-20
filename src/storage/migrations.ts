import { MCC_CATEGORIES } from "../core/mcc.ts";
import { ancestorsOf, topCategoryOf } from "../core/taxonomy.ts";
import { TAXONOMY } from "../core/taxonomy-tree.ts";

export type Migration = {
  readonly to: number;
  readonly up: string;
};

/**
 * The MCC seed is generated from `src/core/mcc.ts` so the table has one source.
 * Values are interpolated rather than bound because a migration's `up` is a
 * script, not a statement — the inputs are a compile-time constant of integers
 * and closed-list category ids, so there is no untrusted string here.
 */
function seedMccCategories(): string {
  return MCC_CATEGORIES
    .map((row) => `INSERT INTO mcc_categories (mcc, category, samples, agreeing) VALUES ('${row.mcc}', '${row.category}', ${row.samples}, ${row.agreeing});`)
    .join("\n");
}

/**
 * The category tree as two lookup tables, generated from `core/taxonomy-tree.ts`
 * like the MCC seed: `category_rollup` maps every id to its group, so a
 * correction stored at any depth still yields one of the 22, and
 * `category_ancestors` holds every id with itself and each ancestor, so a filter
 * on an id matches everything below it in SQL, ahead of `LIMIT`.
 */
function seedCategoryTree(): string {
  const rollup = TAXONOMY.map((entry) => `INSERT INTO category_rollup (id, top_id) VALUES ('${entry.id}', '${String(topCategoryOf(entry.id))}');`);
  const ancestors = TAXONOMY.flatMap((entry) =>
    ancestorsOf(entry.id).map((ancestor) => `INSERT INTO category_ancestors (id, ancestor_id) VALUES ('${entry.id}', '${ancestor}');`),
  );
  return [...rollup, ...ancestors].join("\n");
}

/** The MCC rows that descend to a subcategory, as updates over the `to: 2` seed. */
function seedMccSubcategories(): string {
  return MCC_CATEGORIES
    .flatMap((row) => {
      if (row.subcategory === undefined) {
        return [];
      }
      return [`UPDATE mcc_categories SET subcategory = '${row.subcategory}', subcategory_agreeing = ${String(row.subcategoryAgreeing)} WHERE mcc = '${row.mcc}';`];
    })
    .join("\n");
}

/**
 * Droppable: any mismatch is resolved by refetching from Pluggy (§10).
 *
 * **Bump `to` when the description normalizer changes.** `description_norm` is
 * written at insert and never recomputed, so appending an acquirer prefix to
 * `core/description.ts` leaves every cached row carrying the old value. The
 * rebuild policy is the re-derive pass, and this number is what triggers it.
 *
 * **Bump `to` when the mapper changes what an existing column means.** A cached
 * row keeps the old meaning until it is refetched, and only a rebuild refetches
 * an account whose `lastUpdatedAt` has not moved.
 *
 * **Bump `to` when the mapper starts reading a new field**: rows already cached
 * never get it otherwise.
 *
 * **Bump `to` when a seeded constant changes** (the taxonomy, the MCC table):
 * the seeds read the constants as they are when the migrations run, so only a
 * rebuild puts a changed table into an existing cache.
 *
 * Under `rebuild`, `apply` replays every entry from 0 against a dropped file,
 * so a future `{to: 2}` is an additional statement rather than an `ALTER` — a
 * `CREATE TABLE transactions` in both entries would fail on the second.
 */
export const CACHE_MIGRATIONS: readonly Migration[] = [
  {
    to: 1,
    up: `
      CREATE TABLE transactions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        account_type TEXT NOT NULL,
        account_subtype TEXT,
        occurred_at TEXT NOT NULL,
        local_date TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL,
        original_amount_cents INTEGER,
        original_currency TEXT,
        description TEXT NOT NULL,
        description_norm TEXT NOT NULL,
        category_id TEXT,
        document TEXT,
        counterparty_name TEXT,
        payment_method TEXT,
        mcc TEXT,
        bill_id TEXT,
        instalment_number INTEGER,
        instalment_total INTEGER,
        purchase_date TEXT
      );
      CREATE INDEX transactions_by_date ON transactions(local_date DESC, id DESC);
      CREATE INDEX transactions_by_account ON transactions(account_id, local_date DESC);

      CREATE TABLE transaction_sync (
        account_id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        last_updated_at TEXT
      );
    `,
  },
  {
    to: 2,
    up: `
      ALTER TABLE transactions ADD COLUMN top_category_id TEXT;
      CREATE INDEX transactions_by_document ON transactions(document);

      CREATE TABLE mcc_categories (
        mcc TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        samples INTEGER NOT NULL,
        agreeing INTEGER NOT NULL
      );
      ${seedMccCategories()}
    `,
  },
  {
    to: 3,
    up: `
      ALTER TABLE transactions ADD COLUMN bill_forecast_date TEXT;
    `,
  },
  {
    to: 4,
    up: `
      -- document changed meaning for credits (payer, not receiver): rebuild
    `,
  },
  {
    to: 5,
    up: `
      CREATE TABLE category_rollup (
        id TEXT PRIMARY KEY,
        top_id TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE category_ancestors (
        id TEXT NOT NULL,
        ancestor_id TEXT NOT NULL,
        PRIMARY KEY (id, ancestor_id)
      ) WITHOUT ROWID;
      ${seedCategoryTree()}

      ALTER TABLE mcc_categories ADD COLUMN subcategory TEXT;
      ALTER TABLE mcc_categories ADD COLUMN subcategory_agreeing INTEGER;
      ${seedMccSubcategories()}
    `,
  },
  {
    to: 6,
    up: `
      ALTER TABLE transactions ADD COLUMN operation_type TEXT;
    `,
  },
  {
    to: 7,
    up: `
      ALTER TABLE transactions ADD COLUMN description_raw TEXT;
      ALTER TABLE transactions ADD COLUMN card_last_four TEXT;
      ALTER TABLE transactions ADD COLUMN merchant_business_name TEXT;
      ALTER TABLE transactions ADD COLUMN merchant_cnpj TEXT;
      ALTER TABLE transactions ADD COLUMN merchant_cnae TEXT;
    `,
  },
  {
    to: 8,
    up: `
      CREATE TABLE bills (
        account_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        id TEXT NOT NULL,
        closing_date TEXT,
        due_date TEXT NOT NULL,
        total_cents INTEGER NOT NULL,
        currency TEXT NOT NULL,
        minimum_payment_cents INTEGER,
        finance_charges_cents INTEGER NOT NULL,
        payments_cents INTEGER NOT NULL,
        payment_count INTEGER NOT NULL
      );
      CREATE INDEX bills_by_account ON bills(account_id, position);
      CREATE TABLE bill_payments (
        account_id TEXT NOT NULL,
        bill_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        payment_id TEXT,
        amount_cents INTEGER NOT NULL,
        payment_date TEXT,
        payment_mode TEXT
      );
      CREATE INDEX bill_payments_by_date ON bill_payments(account_id, payment_date);
      CREATE TABLE bill_sync (
        account_id TEXT PRIMARY KEY,
        last_updated_at TEXT
      );
    `,
  },
];

/**
 * Never dropped: overrides, rules, closing days, spending groups and named
 * cards live here (§10). `match_json` is the normalized match (ADR-0015). A grammar change
 * that would refuse a stored match ships with a DATA migration that rewrites
 * it (ADR-0019).
 *
 * Uniqueness is an inline column or table constraint, never a separate `CREATE UNIQUE
 * INDEX`: an in-memory cache replays these statements with `CREATE TABLE `
 * rewritten to `CREATE TABLE userdata.`, and an index would land on `main`.
 */
export const DATA_MIGRATIONS: readonly Migration[] = [
  {
    to: 1,
    up: `
      CREATE TABLE category_overrides (
        transaction_id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE counterparty_categories (
        document TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        origin TEXT NOT NULL,
        samples INTEGER,
        agreeing INTEGER,
        created_at TEXT NOT NULL
      );

      CREATE TABLE category_snapshot (
        transaction_id TEXT PRIMARY KEY,
        category_id TEXT NOT NULL,
        top_category_id TEXT,
        harvested_at TEXT NOT NULL
      );
    `,
  },
  {
    to: 2,
    up: `
      CREATE TABLE card_closing_day (
        account_id TEXT PRIMARY KEY,
        day INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    to: 3,
    up: `
      CREATE TABLE owner_documents (
        connection_id TEXT PRIMARY KEY,
        document TEXT NOT NULL,
        harvested_at TEXT NOT NULL
      );
    `,
  },
  {
    to: 4,
    up: `
      CREATE TABLE spending_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        purpose TEXT NOT NULL,
        match_json TEXT NOT NULL,
        monthly_limit_cents INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    to: 5,
    up: `
      CREATE TABLE named_cards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE named_card_members (
        account_id TEXT NOT NULL,
        last_four TEXT NOT NULL,
        card_id TEXT NOT NULL,
        PRIMARY KEY (account_id, last_four)
      ) WITHOUT ROWID;
    `,
  },
];
