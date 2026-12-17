import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { Transaction } from "../../src/core/transaction.ts";
import { createServer } from "../../src/mcp/server.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { tx } from "../fakes/transaction-builder.ts";

/**
 * One month of synthetic spending, enough to tell a group from its
 * subcategories: an Uber ride and a bus fare under Transportation next to a
 * fuel row Pluggy left at the group, the same for Food and drinks, and one card
 * bill payment that must never count as spending.
 */
function card(id: string, categoryId: string, amountCents: number, mcc: string | null = null): Transaction {
  return tx({
    id, accountId: "acc-2", accountType: "CREDIT", accountSubtype: "CREDIT_CARD",
    localDate: "2026-05-10", occurredAt: "2026-05-10T15:00:00.000Z", categoryId, amountCents, mcc,
  });
}

function bank(id: string, categoryId: string, amountCents: number): Transaction {
  return tx({ id, accountId: "acc-1", localDate: "2026-05-12", occurredAt: "2026-05-12T15:00:00.000Z", categoryId, amountCents });
}

const TRANSACTIONS: readonly Transaction[] = [
  card("uber", "19010000", -3_000, "4121"),
  card("bus", "19020000", -500),
  bank("fuel-group", "19000000", -8_000),
  card("ifood", "11020000", -4_500),
  card("restaurant", "11010000", -6_000),
  card("bakery", "11000000", -1_200),
  bank("card-bill", "05100000", -50_000),
  card("card-bill-in", "05100000", 50_000),
];

type Payload = Record<string, unknown> & {
  readonly spent: string;
  readonly groups: readonly Record<string, unknown>[];
  readonly transactions: readonly Record<string, unknown>[];
};

async function connect() {
  const source = fakeSource({ transactions: { "acc-1": TRANSACTIONS.filter((row) => row.accountId === "acc-1"), "acc-2": TRANSACTIONS.filter((row) => row.accountId === "acc-2") } });
  const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const range = { startDate: "2026-05-01", endDate: "2026-05-31" };
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Payload> => {
    const result = await client.callTool({ name, arguments: { ...range, ...args } });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);
    assert.notEqual(result.isError, true, content.text);
    return JSON.parse(content.text) as Payload;
  };
  const close = async () => {
    await client.close();
    await server.close();
  };
  return { client, call, close };
}

const RIDE_HAILING = { id: "19010000", label: { pt: "Táxi e transporte privado urbano", en: "Taxi and ride-hailing" } };

function slim(groups: readonly Record<string, unknown>[], keyField: string) {
  return groups.map((group) => ({ key: group[keyField], label: group["label"], spent: group["spent"] }));
}

describe("subcategories end to end", () => {
  it("keeps totals by category identical to the 22 groups", async () => {
    const { call, close } = await connect();
    try {
      const totals = await call("summarizeTransactions");
      assert.deepEqual(slim(totals.groups, "category"), [
        { key: "11000000", label: "Alimentos e bebidas", spent: "117.00" },
        { key: "19000000", label: "Transporte", spent: "115.00" },
        { key: "05000000", label: "Transferências", spent: "0.00" },
      ]);
      assert.equal(totals.spent, "232.00");
    } finally {
      await close();
    }
  });

  it("shows an Uber ride as Transportation with the ride-hailing subcategory in both languages", async () => {
    const { call, close } = await connect();
    try {
      const listed = await call("listTransactions", { limit: 100 });
      const byId = new Map(listed.transactions.map((row) => [row["id"], row]));
      const uber = byId.get("uber");
      assert.ok(uber !== undefined);
      assert.equal(uber["category"], "19000000");
      assert.equal(uber["categorySrc"], "pluggy");
      assert.deepEqual(uber["subcategory"], RIDE_HAILING);
      assert.equal("subcategory" in (byId.get("fuel-group") ?? {}), false);
      assert.equal("subcategory" in (byId.get("bakery") ?? {}), false);

      const details = await call("getTransactionDetails", { ids: ["uber"] });
      assert.deepEqual(details.transactions[0]?.["subcategory"], RIDE_HAILING);
    } finally {
      await close();
    }
  });

  it("filters a subcategory to its own rows and a group to everything under it", async () => {
    const { call, close } = await connect();
    try {
      const rides = await call("summarizeTransactions", { categories: ["19010000"] });
      assert.equal(rides.spent, "30.00");
      assert.deepEqual(rides.groups.map((group) => group["sampleIds"]), [["uber"]]);

      const transport = await call("summarizeTransactions", { categories: ["19000000"] });
      assert.equal(transport.spent, "115.00");
      assert.deepEqual([...(transport.groups[0]?.["sampleIds"] as string[])].sort(), ["bus", "fuel-group", "uber"]);
    } finally {
      await close();
    }
  });

  it("groups by subcategory, one bucket per group for rows without one, adding up to the total", async () => {
    const { call, close } = await connect();
    try {
      const bySub = await call("summarizeTransactions", { groupBy: "subcategory" });
      assert.equal(bySub["groupBy"], "subcategory");
      assert.deepEqual(slim(bySub.groups, "subcategory"), [
        { key: "19000000", label: "Transporte (sem subcategoria)", spent: "80.00" },
        { key: "11010000", label: "Restaurantes, bares e lanchonetes", spent: "60.00" },
        { key: "11020000", label: "Delivery de alimentos", spent: "45.00" },
        { key: "19010000", label: "Táxi e transporte privado urbano", spent: "30.00" },
        { key: "11000000", label: "Alimentos e bebidas (sem subcategoria)", spent: "12.00" },
        { key: "19020000", label: "Transporte público", spent: "5.00" },
        { key: "05100000", label: "Pagamento de cartão de crédito", spent: "0.00" },
      ]);
      const summed = bySub.groups.reduce((sum, group) => sum + Number(group["spent"]), 0);
      assert.equal(summed.toFixed(2), bySub.spent);
      assert.deepEqual(bySub["withoutSubcategory"], [
        { category: "19000000", label: "Transporte", count: 1, spent: "80.00" },
        { category: "11000000", label: "Alimentos e bebidas", count: 1, spent: "12.00" },
      ]);
    } finally {
      await close();
    }
  });

  it("says a subcategory total is a lower bound when its group has rows without one", async () => {
    const { call, close } = await connect();
    try {
      const rides = await call("summarizeTransactions", { categories: ["19010000"] });
      assert.deepEqual(rides["withoutSubcategory"], [{ category: "19000000", label: "Transporte", count: 1, spent: "80.00" }]);

      const transport = await call("summarizeTransactions", { categories: ["19000000"] });
      assert.equal("withoutSubcategory" in transport, false);

      const ridesAndFood = await call("summarizeTransactions", { categories: ["19010000", "11000000"] });
      assert.deepEqual(ridesAndFood["withoutSubcategory"], [{ category: "19000000", label: "Transporte", count: 1, spent: "80.00" }]);

      const delivery = await call("listTransactions", { categories: ["11020000"], limit: 100 });
      assert.deepEqual(delivery.transactions.map((row) => row["id"]), ["ifood"]);
      assert.deepEqual(delivery["withoutSubcategory"], [{ category: "11000000", label: "Alimentos e bebidas", count: 1 }]);

      const compared = await call("compareSpending", {
        startDate: undefined,
        endDate: undefined,
        periodA: { startDate: "2026-04-01", endDate: "2026-04-30" },
        periodB: { startDate: "2026-05-01", endDate: "2026-05-31" },
        categories: ["19010000"],
      });
      const periodA = compared["periodA"] as Record<string, unknown>;
      const periodB = compared["periodB"] as Record<string, unknown>;
      assert.deepEqual(periodA["withoutSubcategory"], []);
      assert.deepEqual(periodB["withoutSubcategory"], [{ category: "19000000", label: "Transporte", count: 1, spent: "80.00" }]);
    } finally {
      await close();
    }
  });
});
