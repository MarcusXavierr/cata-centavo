import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createTransactionReader } from "../../src/core/transactions.ts";
import { createPluggyClient } from "../../src/pluggy/client.ts";
import { toFailure } from "../../src/pluggy/errors.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { fakeFetch, fakeJwt, json } from "../fakes/fake-fetch.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fixedClock } from "../fakes/fixed-clock.ts";
import { IDENTITY_SECRETS, identityBody, OWNER_CPF } from "../fakes/pluggy-identity.ts";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const ITEM = "aaaaaaaa-1111-2222-3333-444444444444";

/** Pluggy as the real client sees it: one item, one checking account, one PIX from the owner, a full identity. */
function pluggy(url: URL): Response {
  switch (url.pathname) {
    case `/items/${ITEM}`:
      return json({ id: ITEM, connector: { id: 200, name: "Nubank" }, status: "UPDATED", executionStatus: "SUCCESS", lastUpdatedAt: "2026-12-14T09:00:00.000Z", consecutiveFailedLoginAttempts: 0 });
    case "/accounts":
      return json({ total: 1, totalPages: 1, page: 1, results: [{ id: "acc-bank", itemId: ITEM, type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta", marketingName: null, balance: 10, currencyCode: "BRL", creditData: null }] });
    case "/v2/transactions":
      return json({
        results: [{
          id: "pix-in", accountId: "acc-bank", date: "2026-12-10T15:00:00.000Z", description: "PIX RECEBIDO", amount: 500,
          amountInAccountCurrency: null, currencyCode: "BRL", categoryId: "05000000",
          paymentData: { paymentMethod: "PIX", payer: { name: "OWNER", documentNumber: { value: "123.456.789-09", type: "CPF" } }, receiver: null },
        }],
        next: null,
      });
    case "/identity":
      return json(identityBody({ itemId: ITEM }));
    default:
      return json({ message: "not found" }, 404);
  }
}

function bytesOf(path: string): string {
  return [path, `${path}-wal`].filter((candidate) => existsSync(candidate)).map((candidate) => readFileSync(candidate).toString("latin1")).join("");
}

describe("identity privacy on disk", () => {
  it("stores the owner's CPF and nothing else from identity in either file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cata-owner-privacy-"));
    const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
    try {
      const fetch = fakeFetch((request) => {
        if (request.url.endsWith("/auth")) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + 7_200_000)) });
        }
        return pluggy(new URL(request.url));
      });
      const clock = fixedClock(NOW);
      const bank = createPluggyClient({ credentials: { clientId: "id", clientSecret: "secret" }, clock, fetch, baseUrl: "https://api.test", sleep: async () => {}, log: fakeLogger() });
      const databases = openDatabases(paths);
      const store = createTransactionStore(databases.db, fakeLogger(), clock);
      const reader = createTransactionReader({ bank, store, toFailure, log: fakeLogger(), clock });

      await reader.load([ITEM]);

      const owners = databases.db.prepare("SELECT connection_id, document, harvested_at FROM userdata.owner_documents").all().map((row) => ({ ...row }));
      assert.deepEqual(owners, [{ connection_id: ITEM, document: OWNER_CPF, harvested_at: NOW.toISOString() }]);
      assert.equal(reader.byIds(["pix-in"])[0]?.categorySrc, "identity");
      const tables = databases.db.prepare("SELECT name FROM userdata.sqlite_master WHERE type = 'table'").all().map((row) => String(row["name"]));
      const holdingCpf = tables.filter((table) => {
        const rows = databases.db.prepare(`SELECT * FROM userdata.${table}`).all();
        return JSON.stringify(rows).includes(OWNER_CPF);
      });
      assert.deepEqual(holdingCpf, ["owner_documents"]);
      databases.close();

      const onDisk = bytesOf(paths.cacheDb) + bytesOf(paths.dataDb);
      assert.ok(onDisk.includes(OWNER_CPF), "the probe reads the files it means to");
      for (const secret of Object.values(IDENTITY_SECRETS)) {
        assert.equal(onDisk.includes(secret), false, secret);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
