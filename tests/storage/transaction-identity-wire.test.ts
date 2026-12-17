import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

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
const ITEM = "cccccccc-1111-2222-3333-444444444444";
const ITEM_UPDATED = "2026-12-14T09:00:00.000Z";

type RowBase = { readonly id: string; readonly accountId: string; readonly day: string; readonly amount: number };

function row({ id, accountId, day, amount }: RowBase, extra: Record<string, unknown>): Record<string, unknown> {
  return { id, accountId, date: `2026-12-${day}T15:00:00.000Z`, description: id.toUpperCase(), descriptionRaw: null, amount, amountInAccountCurrency: null, currencyCode: "BRL", merchant: null, ...extra };
}

/** A card purchase Pluggy enriched, a plain card purchase, and a PIX with no identity at all. Synthetic values only. */
const ROWS: readonly Record<string, unknown>[] = [
  row({ id: "card-buy", accountId: "acc-card", day: "01", amount: 30 }, {
    description: "VINDI *EXEMPLO",
    descriptionRaw: "VINDI*EXEMPLO COM 01/03",
    creditCardMetadata: { cardNumber: "0042", billId: "bill-1" },
    merchant: { name: "EXEMPLO", businessName: "EXEMPLO COMERCIO LTDA", cnpj: "12.345.678/0001-95", cnae: "4711302", category: "Supermercados" },
  }),
  row({ id: "card-plain", accountId: "acc-card", day: "02", amount: 12 }, { description: "PADARIA", descriptionRaw: "PADARIA", creditCardMetadata: { cardNumber: "7781" } }),
  row({ id: "pix", accountId: "acc-bank", day: "03", amount: -15 }, { paymentData: { paymentMethod: "PIX", payer: null, receiver: null } }),
];

const ACCOUNTS = [
  { id: "acc-bank", itemId: ITEM, type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta", marketingName: null, balance: 10, currencyCode: "BRL", creditData: null },
  { id: "acc-card", itemId: ITEM, type: "CREDIT", subtype: "CREDIT_CARD", name: "Cartao", marketingName: null, balance: 42, currencyCode: "BRL", creditData: null },
];

function pluggy(url: URL, rows: readonly Record<string, unknown>[]): Response {
  switch (url.pathname) {
    case `/items/${ITEM}`:
      return json({ id: ITEM, connector: { id: 200, name: "Banco" }, status: "UPDATED", executionStatus: "SUCCESS", lastUpdatedAt: ITEM_UPDATED, consecutiveFailedLoginAttempts: 0 });
    case "/accounts":
      return json({ total: ACCOUNTS.length, totalPages: 1, page: 1, results: ACCOUNTS });
    case "/v2/transactions":
      return json({ results: rows.filter((entry) => entry["accountId"] === url.searchParams.get("accountId")), next: null });
    case "/identity":
      return json(identityBody({ itemId: ITEM }));
    default:
      return json({ message: "not found" }, 404);
  }
}

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "cata-identity-"));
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
      walks.push(url.searchParams.get("accountId") ?? "");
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

/** A cache file as the previous version left it: no identity columns, the card purchase cached, both accounts stamped as synced. */
function stampPreviousCache(path: string): void {
  const raw = new DatabaseSync(path);
  for (const migration of CACHE_MIGRATIONS.filter((entry) => entry.to <= 6)) {
    raw.exec(migration.up);
  }
  raw.exec(`
    INSERT INTO transactions (id, account_id, connection_id, account_type, occurred_at, local_date, amount_cents, currency, description, description_norm, category_id)
      VALUES ('card-buy', 'acc-card', '${ITEM}', 'CREDIT', '2026-12-01T15:00:00.000Z', '2026-12-01', -3000, 'BRL', 'VINDI *EXEMPLO', 'VINDI EXEMPLO', NULL);
    INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-bank', '${ITEM}', '${ITEM_UPDATED}');
    INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-card', '${ITEM}', '${ITEM_UPDATED}');
    PRAGMA user_version = 6;
  `);
  raw.close();
}

type Identity = { cardLastFour: unknown; descriptionRaw: unknown; merchantBusinessName: unknown; merchantCnpj: unknown; merchantCnae: unknown };

function identityOf(transaction: Identity | undefined): Identity {
  return {
    cardLastFour: transaction?.cardLastFour,
    descriptionRaw: transaction?.descriptionRaw,
    merchantBusinessName: transaction?.merchantBusinessName,
    merchantCnpj: transaction?.merchantCnpj,
    merchantCnae: transaction?.merchantCnae,
  };
}

const CARD_BUY: Identity = {
  cardLastFour: "0042",
  descriptionRaw: "VINDI*EXEMPLO COM 01/03",
  merchantBusinessName: "EXEMPLO COMERCIO LTDA",
  merchantCnpj: "12345678000195",
  merchantCnae: "4711302",
};

describe("a transaction's identity from Pluggy's JSON to the cache", () => {
  it("stores the card's last four, the raw description and the merchant, and nothing for a row that has none", async () => {
    const { paths, cleanup } = scratch();
    try {
      const { reader, databases } = readerOver(paths);
      await reader.load([ITEM]);

      const byId = new Map(reader.byIds(["card-buy", "pix"]).map((tx) => [tx.id, tx]));

      assert.deepEqual(identityOf(byId.get("card-buy")), CARD_BUY);
      assert.deepEqual(identityOf(byId.get("pix")), { cardLastFour: null, descriptionRaw: null, merchantBusinessName: null, merchantCnpj: null, merchantCnae: null });
      databases.close();
    } finally {
      cleanup();
    }
  });

  it("rebuilds a cache stamped at 6 and walks Pluggy again, so the cached card purchase picks up its identity", async () => {
    const { paths, cleanup } = scratch();
    try {
      stampPreviousCache(paths.cacheDb);
      const { reader, walks, databases } = readerOver(paths);

      assert.equal(databases.db.prepare("PRAGMA main.user_version").get()?.["user_version"], 7);
      await reader.load([ITEM]);

      assert.deepEqual([...walks].sort(), ["acc-bank", "acc-card"]);
      assert.deepEqual(identityOf(reader.byIds(["card-buy"])[0]), CARD_BUY);
      databases.close();
    } finally {
      cleanup();
    }
  });

  it("refuses a page whose merchant CNPJ is not a string", async () => {
    const { paths, cleanup } = scratch();
    try {
      const { reader, databases } = readerOver(paths, [row({ id: "odd", accountId: "acc-bank", day: "05", amount: -1 }, { merchant: { cnpj: 12345678000195 } })]);

      await assert.rejects(reader.load([ITEM]), (error: unknown) => error instanceof ResponseShapeError && /merchant/u.test(error.message));
      databases.close();
    } finally {
      cleanup();
    }
  });
});
