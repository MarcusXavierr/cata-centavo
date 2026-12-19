import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { aggregate } from "../../src/core/aggregate.ts";
import { createTransactionReader, type TransactionReader } from "../../src/core/transactions.ts";
import { readSpendingPeriod } from "../../src/mcp/tools/spending-period.ts";
import { createPluggyClient } from "../../src/pluggy/client.ts";
import { toFailure } from "../../src/pluggy/errors.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { account } from "../fakes/fake-bank.ts";
import { fakeFetch, fakeJwt, json } from "../fakes/fake-fetch.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fixedClock } from "../fakes/fixed-clock.ts";
import { identityBody } from "../fakes/pluggy-identity.ts";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const TODAY = "2026-12-14";
const ITEM = "dddddddd-1111-2222-3333-444444444444";
const ITEM_UPDATED = "2026-12-14T09:00:00.000Z";

function cardRow(id: string, day: string, amount: number, categoryId: string): Record<string, unknown> {
  return { id, accountId: "acc-card", date: `2026-12-${day}T15:00:00.000Z`, description: id.toUpperCase(), descriptionRaw: null, amount, amountInAccountCurrency: null, currencyCode: "BRL", categoryId, merchant: null };
}

/** A card credit paid by boleto from an account that isn't connected, and a refund of a purchase. Pluggy signs card credits negative. Synthetic values only. */
const ROWS: readonly Record<string, unknown>[] = [
  cardRow("slip-in", "05", -250, "05000000"),
  cardRow("estorno", "06", -40, "08090000"),
];

/** The card's bill lists the boleto with every field Pluggy sends on a payment. */
const BILLS = [{
  id: "bill-dec",
  dueDate: "2027-01-10T03:00:00.000Z",
  billClosingDate: "2026-12-28T03:00:00.000Z",
  totalAmount: 500,
  totalAmountCurrencyCode: "BRL",
  financeCharges: [{ amount: 1.5, currencyCode: "BRL", type: "LATE_PAYMENT_FEE" }],
  payments: [{ id: "pay-1", amount: 250, currencyCode: "BRL", paymentDate: "2026-12-05T03:00:00.000Z", paymentMode: "BANK_SLIP", valueType: "OTHER" }],
}];

const ACCOUNTS = [
  { id: "acc-bank", itemId: ITEM, type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta", marketingName: null, balance: 10, currencyCode: "BRL", creditData: null },
  { id: "acc-card", itemId: ITEM, type: "CREDIT", subtype: "CREDIT_CARD", name: "Cartao", marketingName: null, balance: 42, currencyCode: "BRL", creditData: null },
];

const CORE_ACCOUNTS = [account("acc-bank", { connectionId: ITEM }), account("acc-card", { connectionId: ITEM, type: "CREDIT", subtype: "CREDIT_CARD" })];

type Requests = { readonly transactions: string[]; readonly bills: string[] };

function pluggy(url: URL, billsDown: () => boolean): Response {
  switch (url.pathname) {
    case `/items/${ITEM}`:
      return json({ id: ITEM, connector: { id: 200, name: "Banco" }, status: "UPDATED", executionStatus: "SUCCESS", lastUpdatedAt: ITEM_UPDATED, consecutiveFailedLoginAttempts: 0 });
    case "/accounts":
      return json({ total: ACCOUNTS.length, totalPages: 1, page: 1, results: ACCOUNTS });
    case "/v2/transactions":
      return json({ results: ROWS.filter((entry) => entry["accountId"] === url.searchParams.get("accountId")), next: null });
    case "/bills":
      if (billsDown()) {
        return json({ message: "service unavailable" }, 503);
      }
      return json({ total: BILLS.length, totalPages: 1, page: 1, results: BILLS });
    case "/identity":
      return json(identityBody({ itemId: ITEM }));
    default:
      return json({ message: "not found" }, 404);
  }
}

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "cata-bill-payments-wire-"));
  const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
  return { paths, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function readerOver(paths: ReturnType<typeof scratch>["paths"], billsDown: () => boolean = () => false) {
  const requests: Requests = { transactions: [], bills: [] };
  const fetch = fakeFetch((request) => {
    if (request.url.endsWith("/auth")) {
      return json({ apiKey: fakeJwt(new Date(NOW.getTime() + 7_200_000)) });
    }
    const url = new URL(request.url);
    if (url.pathname === "/v2/transactions") {
      requests.transactions.push(url.searchParams.get("accountId") ?? "");
    }
    if (url.pathname === "/bills") {
      requests.bills.push(url.searchParams.get("accountId") ?? "");
    }
    return pluggy(url, billsDown);
  });
  const clock = fixedClock(NOW);
  const bank = createPluggyClient({ credentials: { clientId: "id", clientSecret: "secret" }, clock, fetch, baseUrl: "https://api.test", sleep: async () => {}, log: fakeLogger() });
  const databases = openDatabases(paths);
  const store = createTransactionStore(databases.db, fakeLogger(), clock);
  const reader = createTransactionReader({ bank, store, toFailure, log: fakeLogger(), clock });
  return { reader, requests, databases };
}

/** The December totals the spending tools would report, by date. */
function receivedIds(reader: TransactionReader): readonly string[] {
  const rows = readSpendingPeriod({ reader, input: { startDate: "2026-12-01", endDate: "2026-12-31" }, accounts: CORE_ACCOUNTS, cycles: null, today: TODAY }).rows;
  return rows.filter((row) => aggregate([row], TODAY).receivedCents > 0).map(({ id }) => id).sort();
}

describe("a bill's payment list from Pluggy's JSON to the totals", () => {
  it("caches the payment with the card's walk and leaves the credit it lists out of received, while the refund stays", async () => {
    const { paths, cleanup } = scratch();
    try {
      const { reader, databases } = readerOver(paths);
      await reader.load([ITEM]);

      assert.deepEqual(reader.bills("acc-card")?.map((bill) => bill.payments), [[{ id: "pay-1", amountCents: 25_000, date: "2026-12-05", mode: "BANK_SLIP" }]]);
      assert.deepEqual(receivedIds(reader), ["estorno"]);
      databases.close();
    } finally {
      cleanup();
    }
  });

  it("saves the transactions when the bills request fails, then asks for the bills alone on the next load", async () => {
    const { paths, cleanup } = scratch();
    try {
      let down = true;
      const { reader, requests, databases } = readerOver(paths, () => down);
      await reader.load([ITEM]);

      assert.deepEqual(reader.query({ accountIds: ["acc-card"], from: "2026-12-01", to: "2026-12-31" }).map(({ id }) => id).sort(), ["estorno", "slip-in"]);
      assert.equal(reader.bills("acc-card"), null);
      assert.deepEqual(receivedIds(reader), ["estorno", "slip-in"]);

      down = false;
      const walked = requests.transactions.length;
      const asked = requests.bills.length;
      await reader.load([ITEM]);

      assert.equal(requests.transactions.length, walked);
      assert.deepEqual(requests.bills.slice(asked), ["acc-card"]);
      assert.deepEqual(receivedIds(reader), ["estorno"]);
      databases.close();
    } finally {
      cleanup();
    }
  });

  it("keeps the saved bills when a later bills request fails", async () => {
    const { paths, cleanup } = scratch();
    try {
      const first = readerOver(paths);
      await first.reader.load([ITEM]);
      first.databases.close();
      const raw = new DatabaseSync(paths.cacheDb);
      raw.exec("UPDATE bill_sync SET last_updated_at = '2026-12-13T09:00:00.000Z'");
      raw.close();

      const second = readerOver(paths, () => true);
      await second.reader.load([ITEM]);

      assert.deepEqual(second.requests.bills, ["acc-card"]);
      assert.equal(second.reader.bills("acc-card")?.[0]?.payments.length, 1);
      assert.deepEqual(receivedIds(second.reader), ["estorno"]);
      second.databases.close();
    } finally {
      cleanup();
    }
  });

  it("reopens a cache stamped at 7 at 8 and fetches transactions and bills again", async () => {
    const { paths, cleanup } = scratch();
    try {
      const raw = new DatabaseSync(paths.cacheDb);
      for (const migration of CACHE_MIGRATIONS.filter((entry) => entry.to <= 7)) {
        raw.exec(migration.up);
      }
      raw.exec(`
        INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-bank', '${ITEM}', '${ITEM_UPDATED}');
        INSERT INTO transaction_sync (account_id, connection_id, last_updated_at) VALUES ('acc-card', '${ITEM}', '${ITEM_UPDATED}');
        PRAGMA user_version = 7;
      `);
      raw.close();
      const { reader, requests, databases } = readerOver(paths);

      assert.equal(databases.db.prepare("PRAGMA main.user_version").get()?.["user_version"], 8);
      await reader.load([ITEM]);

      assert.deepEqual([...requests.transactions].sort(), ["acc-bank", "acc-card"]);
      assert.deepEqual(requests.bills, ["acc-card"]);
      assert.deepEqual(receivedIds(reader), ["estorno"]);
      databases.close();
    } finally {
      cleanup();
    }
  });
});
