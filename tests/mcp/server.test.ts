import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { investmentPosition } from "../fakes/fake-bank.ts";
import { tx } from "../fakes/transaction-builder.ts";
import { normalizeDescription } from "../../src/core/description.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { createServer } from "../../src/mcp/server.ts";

describe("MCP server", () => {
  it("lists every tool even when the configuration is broken", async () => {
    const server = createServer({
      source: { ok: false, problems: ["PLUGGY_CLIENT_SECRET is missing or empty."] },
      version: "0.0.0",
      log: fakeLogger(),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const result = await client.listTools();

    assert.deepEqual(result.tools.map(({ name }) => name), [
      "getAccounts",
      "getBalanceByAccount",
      "getBalance",
      "getTransactions",
      "listTransactions",
      "getTransactionDetails",
      "getInvestments",
      "setCategory",
      "setCounterpartyCategory",
      "listClosingDays",
      "setClosingDay",
      "deleteClosingDay",
      "getBills",
      "getBillSummary",
      "listInstalmentPlans",
      "listSources",
    ]);
    for (const name of ["getTransactions", "listTransactions"]) {
      const properties = result.tools.find((tool) => tool.name === name)?.inputSchema.properties as Record<string, { type?: string }> | undefined;
      assert.equal(properties?.["search"]?.type, "string", name);
    }
    const getProperties = result.tools.find((tool) => tool.name === "getTransactions")?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined;
    assert.deepEqual(getProperties?.["groupBy"]?.enum, ["category", "month", "merchant", "counterparty", "account"]);

    await client.close();
    await server.close();
  });

  it("invokes getInvestments through the assembled server", async () => {
    const server = createServer({
      source: fakeSource({
        investments: {
          "conn-1": [investmentPosition("pos-1", { balanceCents: 15_000, currency: "BRL" })],
        },
      }),
      version: "0.0.0",
      log: fakeLogger(),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const result = await client.callTool({ name: "getInvestments", arguments: {} });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);
    const payload = JSON.parse(content.text);

    assert.equal(payload.totalPositions, 1);
    assert.deepEqual(payload.totals, [{ currency: "BRL", balance: "150.00" }]);

    await client.close();
    await server.close();
  });

  it("searches by text or CNPJ end to end, and getTransactions totals what listTransactions lists", async () => {
    const row = (id: string, description: string, amountCents: number, document: string | null = null) => tx({
      id, accountId: "acc-1", connectionId: "conn-1", localDate: "2026-05-10", amountCents, description,
      descriptionNorm: normalizeDescription(description), document,
    });
    const transactions = [
      row("ifood-plain", "IFOOD", -3_990),
      row("ifood-restaurant", "iFood *Restaurante", -5_250),
      row("ifood-site", "ifood.com", -1_000),
      row("ifood-acquirer", "PAG*IFOOD", -2_500),
      row("market", "MERCADO EXTRA", -10_000),
      row("uber", "UBER", -2_000),
      row("pix-out", "PIX ENVIADO", -7_700, "12345678000190"),
      row("pix-in", "TRANSFERENCIA RECEBIDA", 1_100, "12345678000190"),
    ];
    const server = createServer({ source: fakeSource({ transactions: { "acc-1": transactions } }), version: "0.0.0", log: fakeLogger() });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const range = { startDate: "2026-05-01", endDate: "2026-05-31" };
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: { ...range, ...args } });
      const content = (result.content as { type: "text"; text: string }[])[0];
      assert.ok(content !== undefined);
      assert.notEqual(result.isError, true, content.text);
      return JSON.parse(content.text);
    };
    const idsOf = (payload: { transactions: { id: string }[] }) => payload.transactions.map(({ id }) => id).sort();

    const listed = await call("listTransactions", { search: "ifood", limit: 100 });
    assert.deepEqual(idsOf(listed), ["ifood-acquirer", "ifood-plain", "ifood-restaurant", "ifood-site"]);
    for (const search of ["12.345.678/0001-90", "12345678000190"]) {
      assert.deepEqual(idsOf(await call("listTransactions", { search, limit: 100 })), ["pix-in", "pix-out"]);
    }

    const totals = await call("getTransactions", { search: "ifood" });
    const listedSpent = listed.transactions.reduce((sum: number, { amount }: { amount: string }) => sum - Number(amount.replace(".", "")), 0);
    assert.equal(totals.spent, `${Math.trunc(listedSpent / 100)}.${String(listedSpent % 100).padStart(2, "0")}`);
    assert.equal(totals.groups.reduce((sum: number, { count }: { count: number }) => sum + count, 0), listed.transactions.length);

    await client.close();
    await server.close();
  });
});
