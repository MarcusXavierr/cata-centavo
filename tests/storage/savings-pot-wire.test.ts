import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { aggregate } from "../../src/core/aggregate.ts";
import { createTransactionReader } from "../../src/core/transactions.ts";
import { createPluggyClient } from "../../src/pluggy/client.ts";
import { ResponseShapeError, toFailure } from "../../src/pluggy/errors.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { fakeFetch, fakeJwt, json } from "../fakes/fake-fetch.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fixedClock } from "../fakes/fixed-clock.ts";
import { identityBody } from "../fakes/pluggy-identity.ts";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const TODAY = "2026-12-14";
const ITEM = "bbbbbbbb-1111-2222-3333-444444444444";
const ITEM_UPDATED = "2026-12-14T09:00:00.000Z";
const POT = "TRANSFERENCIA_SALDO_RESERVADO";
const OWNER = { name: "OWNER", documentNumber: { value: "123.456.789-09", type: "CPF" } };

function row(id: string, day: string, amount: number, extra: Record<string, unknown>): Record<string, unknown> {
  return { id, accountId: "acc-bank", date: `2026-12-${day}T15:00:00.000Z`, description: id.toUpperCase(), amount, amountInAccountCurrency: null, currencyCode: "BRL", ...extra };
}

/** A pot deposit, a pot withdrawal from the owner's own CPF, a PIX with the pot's category, and a row with no code at all. */
const ROWS: readonly Record<string, unknown>[] = [
  row("pot-in", "01", -60, { categoryId: "05060000", operationType: POT }),
  row("pot-out-own", "02", 20, { categoryId: "05060000", operationType: POT, paymentData: { paymentMethod: "PIX", payer: OWNER, receiver: null } }),
  row("pix", "03", -15, { categoryId: "05060000", operationType: "PIX" }),
  row("untagged", "04", -5, { categoryId: "11000000" }),
];

function pluggy(url: URL, rows: readonly Record<string, unknown>[]): Response {
  switch (url.pathname) {
    case `/items/${ITEM}`:
      return json({ id: ITEM, connector: { id: 200, name: "Banco" }, status: "UPDATED", executionStatus: "SUCCESS", lastUpdatedAt: ITEM_UPDATED, consecutiveFailedLoginAttempts: 0 });
    case "/accounts":
      return json({ total: 1, totalPages: 1, page: 1, results: [{ id: "acc-bank", itemId: ITEM, type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta", marketingName: null, balance: 10, currencyCode: "BRL", creditData: null }] });
    case "/v2/transactions":
      return json({ results: rows, next: null });
    case "/identity":
      return json(identityBody({ itemId: ITEM }));
    default:
      return json({ message: "not found" }, 404);
  }
}

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "cata-savings-pot-"));
  const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
  return { paths, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function readerOver(paths: ReturnType<typeof scratch>["paths"], rows: readonly Record<string, unknown>[] = ROWS) {
  const walks: string[] = [];
  const fetch = fakeFetch((request) => {
    if (request.url.endsWith("/auth")) {
      return json({ apiKey: fakeJwt(new Date(NOW.getTime() + 7_200_000)) });
    }
    const url = new URL(request.url);
    if (url.pathname === "/v2/transactions") {
      walks.push(url.pathname);
    }
    return pluggy(url, rows);
  });
  const clock = fixedClock(NOW);
  const bank = createPluggyClient({ credentials: { clientId: "id", clientSecret: "secret" }, clock, fetch, baseUrl: "https://api.test", sleep: async () => {}, log: fakeLogger() });
  const databases = openDatabases(paths);
  const store = createTransactionStore(databases.db, fakeLogger(), clock);
  const reader = createTransactionReader({ bank, store, toFailure, log: fakeLogger(), clock });
  return { reader, walks, databases };
}

const WIDE = { accountIds: ["acc-bank"], from: "2026-01-01", to: "2026-12-31" };

/** A cache file as the previous version left it: no operation_type column, the pot row cached, the account stamped as synced. */
function stampPreviousCache(path: string): void {
  const raw = new DatabaseSync(path);
  for (const migration of CACHE_MIGRATIONS.filter((entry) => entry.to <= 5)) {
    raw.exec(migration.up);
  }
  raw.exec(`
    INSERT INTO transactions (id, account_id, connection_id, account_type, occurred_at, local_date, amount_cents, currency, description, description_norm, category_id)
      VALUES ('pot-in', 'acc-bank', '${ITEM}', 'BANK', '2026-12-01T15:00:00.000Z', '2026-12-01', -6000, 'BRL', 'POT-IN', 'POT-IN', '05060000');
    INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-bank', '${ITEM}', '${ITEM_UPDATED}');
    PRAGMA user_version = 5;
  `);
  raw.close();
}

describe("a savings pot from Pluggy's JSON to the totals", () => {
  it("saves both pot rows, the owner-to-owner withdrawal included, and keeps the PIX as spending", async () => {
    const { paths, cleanup } = scratch();
    try {
      const { reader, databases } = readerOver(paths);
      await reader.load([ITEM]);

      const result = aggregate(reader.query(WIDE), TODAY);
      const byId = new Map(reader.byIds(["pot-out-own", "pot-in", "untagged"]).map((tx) => [tx.id, tx]));

      assert.equal(byId.get("pot-out-own")?.categorySrc, "identity");
      assert.equal(byId.get("pot-out-own")?.category, "04000000");
      assert.equal(byId.get("pot-in")?.operationType, POT);
      assert.equal(byId.get("untagged")?.operationType, null);
      assert.deepEqual(result.saved, { depositedCents: 6_000, withdrawnCents: 2_000 });
      assert.equal(result.spentCents, 2_000);
      assert.equal(result.receivedCents, 0);
      databases.close();
    } finally {
      cleanup();
    }
  });

  it("rebuilds a cache from the previous version and walks Pluggy again, so the pot row picks up its code", async () => {
    const { paths, cleanup } = scratch();
    try {
      stampPreviousCache(paths.cacheDb);
      const { reader, walks, databases } = readerOver(paths);

      assert.equal(databases.db.prepare("PRAGMA main.user_version").get()?.["user_version"], 7);
      await reader.load([ITEM]);

      assert.equal(walks.length, 1);
      assert.equal(reader.byIds(["pot-in"])[0]?.operationType, POT);
      assert.equal(aggregate(reader.query(WIDE), TODAY).saved.depositedCents, 6_000);
      databases.close();
    } finally {
      cleanup();
    }
  });

  it("refuses a page whose operation code is not a string", async () => {
    const { paths, cleanup } = scratch();
    try {
      const { reader, databases } = readerOver(paths, [row("odd", "05", -1, { operationType: 42 })]);

      await assert.rejects(reader.load([ITEM]), (error: unknown) => error instanceof ResponseShapeError && /operationType/u.test(error.message));
      databases.close();
    } finally {
      cleanup();
    }
  });
});
