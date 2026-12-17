import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { todayIn } from "../../src/core/date.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { createServer } from "../../src/mcp/server.ts";
import { creditCard } from "../fakes/card-spending.ts";
import { account, connection } from "../fakes/fake-bank.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { tx } from "../fakes/transaction-builder.ts";

const DELIVERY = {
  any: [{ category: "11020000" }, { regex: "ifood|rappi" }],
  exclude: [{ text: "ifood mercado" }],
};

type Look = { readonly categoryId: string; readonly descriptionNorm: string; readonly amountCents: number };

function row(id: string, localDate: string, look: Look, fields: Partial<Transaction> = {}): Transaction {
  return tx({ id, accountId: "acc-1", connectionId: "conn-1", localDate, occurredAt: `${localDate}T15:00:00.000Z`, description: look.descriptionNorm, ...look, ...fields });
}

const ON_CARD: Partial<Transaction> = { accountId: "acc-2", accountType: "CREDIT", accountSubtype: "CREDIT_CARD" };

type Payload = Record<string, unknown>;

/** A checking account and a card synced just now, with delivery rows on the 1st of the current month. */
async function connect() {
  const today = todayIn({ now: () => new Date() });
  const month = today.slice(0, 7);
  const firstDay = `${month}-01`;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const rows = [
    row("now-ifood", firstDay, { categoryId: "11020000", descriptionNorm: "IFOOD *RESTAURANTE X", amountCents: -4_500 }, ON_CARD),
    row("now-mercado", firstDay, { categoryId: "11010000", descriptionNorm: "IFOOD MERCADO SP", amountCents: -8_000 }, ON_CARD),
    row("now-pix", firstDay, { categoryId: "05000000", descriptionNorm: "PIX ENVIADO IFOOD", amountCents: -2_000 }, { document: "55555555000155", paymentMethod: "PIX" }),
  ];
  const syncedNow = { lastUpdatedAt: new Date() };
  const source = fakeSource({
    connections: [connection("conn-1", syncedNow)],
    accounts: { "conn-1": [account("acc-1", syncedNow), creditCard("acc-2")].map((entry) => ({ ...entry, ...syncedNow })) },
    transactions: { "acc-1": rows.filter((entry) => entry.accountId === "acc-1"), "acc-2": rows.filter((entry) => entry.accountId === "acc-2") },
  });
  const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const raw = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);
    return { isError: result.isError === true, text: content.text };
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<Payload> => {
    const result = await raw(name, args);
    assert.equal(result.isError, false, result.text);
    return JSON.parse(result.text) as Payload;
  };
  const close = async () => {
    await client.close();
    await server.close();
  };
  return { client, call, raw, close, range: { startDate: firstDay, endDate: `${month}-${String(lastDay).padStart(2, "0")}` } };
}

describe("spending groups end to end", () => {
  it("saves a delivery group, lists it and refuses a second group with the same folded name", async () => {
    const { client, call, raw, close } = await connect();
    try {
      const names = (await client.listTools()).tools.map(({ name }) => name);
      for (const name of ["saveSpendingGroup", "updateSpendingGroup", "deleteSpendingGroup", "listSpendingGroups"]) {
        assert.ok(names.includes(name), name);
      }

      const saved = await call("saveSpendingGroup", { name: "Delivery", purpose: "Food brought home", match: DELIVERY, monthlyLimitCents: 30_000 });
      assert.equal(saved["created"], true);
      const group = saved["group"] as Payload;
      assert.match(String(group["id"]), /^grp_/u);

      const { groups } = await call("listSpendingGroups", {}) as { readonly groups: readonly Payload[] };
      assert.equal(groups.length, 1);
      assert.equal(groups[0]?.["monthlyLimit"], "300.00");
      assert.deepEqual(groups[0]?.["match"], { any: [{ category: "11020000" }, { regex: "ifood|rappi" }], exclude: [{ text: "IFOOD MERCADO" }] });

      const refused = await raw("saveSpendingGroup", { name: "délivery ", purpose: "Again", match: DELIVERY });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /"Delivery"/u);
    } finally {
      await close();
    }
  });

  it("reads the month through summarizeTransactions with group, equal to the match by purchase date", async () => {
    const { call, close, range } = await connect();
    try {
      await call("saveSpendingGroup", { name: "Delivery", purpose: "Food brought home", match: DELIVERY, monthlyLimitCents: 30_000 });
      const byGroup = await call("summarizeTransactions", { ...range, group: "Delivery" });
      const byMatch = await call("summarizeTransactions", { ...range, match: DELIVERY, cardsBy: "date" });
      assert.equal(byGroup["spent"], byMatch["spent"]);
      assert.equal(byGroup["spent"], "65.00");
    } finally {
      await close();
    }
  });

  it("sees that total in getSpendingGroupsStatus, with the limit it is measured against", async () => {
    const { call, close } = await connect();
    try {
      await call("saveSpendingGroup", { name: "Delivery", purpose: "Food brought home", match: DELIVERY, monthlyLimitCents: 30_000 });
      const status = await call("getSpendingGroupsStatus", {}) as { readonly groups: readonly Payload[] };
      const [group] = status.groups;
      assert.equal(group?.["spent"], "65.00");
      assert.equal(group["rows"], 2);
      const limit = group["limit"] as Payload;
      assert.equal(limit["status"], "ok");
      assert.equal(limit["usedPercent"], "21.7");
    } finally {
      await close();
    }
  });
});
