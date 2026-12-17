import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { CategoryWriter } from "../../src/core/contracts.ts";
import { createTransactionReader } from "../../src/core/transactions.ts";
import { createServer } from "../../src/mcp/server.ts";
import type { Source } from "../../src/mcp/source.ts";
import { createPluggyClient } from "../../src/pluggy/client.ts";
import { toFailure } from "../../src/pluggy/errors.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { fakeFetch, fakeJwt, json } from "../fakes/fake-fetch.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fixedClock } from "../fakes/fixed-clock.ts";
import { identityBody } from "../fakes/pluggy-identity.ts";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const ITEM = "dddddddd-1111-2222-3333-444444444444";
const ITEM_UPDATED = "2026-12-14T09:00:00.000Z";
const JUNE = { startDate: "2026-06-01", endDate: "2026-06-30" };

type RowBase = { readonly id: string; readonly accountId: string; readonly day: string; readonly amount: number };

function row({ id, accountId, day, amount }: RowBase, extra: Record<string, unknown>): Record<string, unknown> {
  return { id, accountId, date: `2026-06-${day}T15:00:00.000Z`, description: id.toUpperCase(), descriptionRaw: null, amount, amountInAccountCurrency: null, currencyCode: "BRL", merchant: null, ...extra };
}

/** Raw Pluggy JSON with synthetic values: an enriched card purchase, a plain one, and a PIX with no identity. */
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

function pluggy(url: URL): Response {
  switch (url.pathname) {
    case `/items/${ITEM}`:
      return json({ id: ITEM, connector: { id: 200, name: "Banco" }, status: "UPDATED", executionStatus: "SUCCESS", lastUpdatedAt: ITEM_UPDATED, consecutiveFailedLoginAttempts: 0 });
    case "/accounts":
      return json({ total: ACCOUNTS.length, totalPages: 1, page: 1, results: ACCOUNTS });
    case "/v2/transactions":
      return json({ results: ROWS.filter((entry) => entry["accountId"] === url.searchParams.get("accountId")), next: null });
    case "/identity":
      return json(identityBody({ itemId: ITEM }));
    default:
      return json({ message: "not found" }, 404);
  }
}

const unusedWriter: CategoryWriter = {
  setCategory: () => ({ updated: 0, unknownIds: [] }),
  setCounterpartyCategory: () => ({ affected: 0 }),
};

/** A cache file as the previous version left it: no identity columns, the card purchase cached, both accounts stamped as synced. */
function stampPreviousCache(path: string): void {
  const raw = new DatabaseSync(path);
  for (const migration of CACHE_MIGRATIONS.filter((entry) => entry.to <= 6)) {
    raw.exec(migration.up);
  }
  raw.exec(`
    INSERT INTO transactions (id, account_id, connection_id, account_type, occurred_at, local_date, amount_cents, currency, description, description_norm)
      VALUES ('card-buy', 'acc-card', '${ITEM}', 'CREDIT', '2026-06-01T15:00:00.000Z', '2026-06-01', -3000, 'BRL', 'VINDI *EXEMPLO', 'VINDI EXEMPLO');
    INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-bank', '${ITEM}', '${ITEM_UPDATED}');
    INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-card', '${ITEM}', '${ITEM_UPDATED}');
    PRAGMA user_version = 6;
  `);
  raw.close();
}

type Payload = Record<string, unknown> & { readonly transactions: readonly Record<string, unknown>[] };

/** The assembled server over the real Pluggy client, the real reader and real files, with a cache the previous version wrote. */
async function connect() {
  const dir = mkdtempSync(join(tmpdir(), "cata-identity-e2e-"));
  const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
  stampPreviousCache(paths.cacheDb);
  const walks: string[] = [];
  const fetch = fakeFetch((request) => {
    if (request.url.endsWith("/auth")) {
      return json({ apiKey: fakeJwt(new Date(NOW.getTime() + 7_200_000)) });
    }
    const url = new URL(request.url);
    if (url.pathname === "/v2/transactions") {
      walks.push(url.searchParams.get("accountId") ?? "");
    }
    return pluggy(url);
  });
  const clock = fixedClock(NOW);
  const bank = createPluggyClient({ credentials: { clientId: "id", clientSecret: "secret" }, clock, fetch, baseUrl: "https://api.test", sleep: async () => {}, log: fakeLogger() });
  const databases = openDatabases(paths);
  const store = createTransactionStore(databases.db, fakeLogger(), clock);
  const reader = createTransactionReader({ bank, store, toFailure, log: fakeLogger(), clock });
  const source: Source = { ok: true, connections: [ITEM], bank, toFailure, reader, writer: unusedWriter };
  const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown>): Promise<Payload> => {
    const result = await client.callTool({ name, arguments: args });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.notEqual(result.isError, true, content?.text);
    return JSON.parse(content?.text ?? "{}") as Payload;
  };
  const cacheVersion = (): unknown => databases.db.prepare("PRAGMA main.user_version").get()?.["user_version"];
  const close = async (): Promise<void> => {
    await client.close();
    databases.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { call, walks, cacheVersion, cacheFile: paths.cacheDb, close };
}

describe("getTransactionDetails shows who and which card is behind a transaction", () => {
  it("shows the card's last four, the merchant and the differing raw description, omits what Pluggy did not send, and serves them from a cache the previous version built after one load", async () => {
    const harness = await connect();
    try {
      const { transactions } = await harness.call("getTransactionDetails", { ids: ["card-buy", "card-plain", "pix"] });
      const byId = new Map(transactions.map((detail) => [detail["id"], detail]));
      const cardBuy = byId.get("card-buy");
      const cardPlain = byId.get("card-plain");
      const pix = byId.get("pix");

      assert.equal(harness.cacheVersion(), 7);
      assert.deepEqual([...harness.walks].sort(), ["acc-bank", "acc-card"]);
      assert.ok(existsSync(harness.cacheFile));
      assert.deepEqual(cardBuy?.["card"], { lastFour: "0042" });
      assert.deepEqual(cardBuy?.["merchant"], { businessName: "EXEMPLO COMERCIO LTDA", cnpj: "12345678000195", cnae: "4711302" });
      assert.equal(cardBuy?.["descriptionRaw"], "VINDI*EXEMPLO COM 01/03");
      assert.deepEqual(cardPlain?.["card"], { lastFour: "7781" });
      assert.equal(cardPlain !== undefined && "merchant" in cardPlain, false);
      assert.equal(cardPlain !== undefined && "descriptionRaw" in cardPlain, false);
      for (const key of ["card", "merchant", "descriptionRaw"]) {
        assert.equal(pix !== undefined && key in pix, false, key);
      }
    } finally {
      await harness.close();
    }
  });

  it("keeps listTransactions lean: no row carries the card, the merchant or the raw description", async () => {
    const harness = await connect();
    try {
      const { transactions } = await harness.call("listTransactions", { ...JUNE, limit: 100 });

      assert.deepEqual(transactions.map((listed) => listed["id"]).sort(), ["card-buy", "card-plain", "pix"]);
      for (const listed of transactions) {
        for (const key of ["card", "cardLastFour", "merchant", "descriptionRaw"]) {
          assert.equal(key in listed, false, `${String(listed["id"])} ${key}`);
        }
      }
    } finally {
      await harness.close();
    }
  });
});
