import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { investmentPosition } from "../fakes/fake-bank.ts";
import { tx } from "../fakes/transaction-builder.ts";
import { normalizeDescription } from "../../src/core/description.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { ACTIVE_LOAN, loanRequests, OVERDRAFT, pluggyLoanSource, SETTLED_LOAN } from "../fakes/pluggy-loans.ts";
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
      "summarizeTransactions",
      "listTransactions",
      "getTransactionDetails",
      "getInvestments",
      "getLoans",
      "setCategory",
      "setCounterpartyCategory",
      "listClosingDays",
      "setClosingDay",
      "deleteClosingDay",
      "getBills",
      "getBillSummary",
      "listInstalmentPlans",
      "listRecurringPayments",
      "listSources",
    ]);
    for (const name of ["summarizeTransactions", "listTransactions"]) {
      const properties = result.tools.find((tool) => tool.name === name)?.inputSchema.properties as Record<string, { type?: string }> | undefined;
      assert.equal(properties?.["search"]?.type, "string", name);
    }
    const getProperties = result.tools.find((tool) => tool.name === "summarizeTransactions")?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined;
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

  it("searches by text or CNPJ end to end, and summarizeTransactions totals what listTransactions lists", async () => {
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

    const totals = await call("summarizeTransactions", { search: "ifood" });
    const listedSpent = listed.transactions.reduce((sum: number, { amount }: { amount: string }) => sum - Number(amount.replace(".", "")), 0);
    assert.equal(totals.spent, `${Math.trunc(listedSpent / 100)}.${String(listedSpent % 100).padStart(2, "0")}`);
    assert.equal(totals.groups.reduce((sum: number, { count }: { count: number }) => sum + count, 0), listed.transactions.length);

    await client.close();
    await server.close();
  });

  it("invokes getLoans through the assembled server and the real Pluggy client", async () => {
    const { source, fetch } = pluggyLoanSource({
      "conn-1": [SETTLED_LOAN, ACTIVE_LOAN],
      "conn-2": [OVERDRAFT],
      "conn-3": [],
    });
    const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const result = await client.callTool({ name: "getLoans", arguments: {} });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);

    assert.equal(result.isError, undefined);
    assert.deepEqual([...loanRequests(fetch)].sort(), [
      "/loans?itemId=conn-1&pageSize=500&page=1",
      "/loans?itemId=conn-2&pageSize=500&page=1",
      "/loans?itemId=conn-3&pageSize=500&page=1",
    ]);
    assert.deepEqual(JSON.parse(content.text), {
      contracts: [
        {
          id: ACTIVE_LOAN.id,
          connectionId: "conn-1",
          institution: "Nubank",
          product: "Personal loan B",
          productType: "CREDITO_PESSOAL_SEM_CONSIGNACAO",
          kind: "loan",
          currency: "BRL",
          contractAmount: "1200.00",
          outstanding: "1234.57",
          nextInstalmentAmount: "345.68",
          contractDueDate: "2027-04-10",
          balanceUpdatedAt: "2026-12-12T09:00:00.000Z",
          instalments: { total: 4, paid: 0, remaining: 4, overdue: 0 },
          cetAnnualPercent: "23.4567",
          effectiveRate: { periodicity: "YEARLY", fixedPercent: "21.3456", indexer: "PRE_FIXADO" },
        },
      ],
      totals: [{ currency: "BRL", outstanding: "1234.57" }],
      totalContracts: 1,
      unavailable: [],
    });

    await client.close();
    await server.close();
  });

  it("detects a six-month streaming charge through the assembled server, with no feature-specific Pluggy call", async () => {
    const months = ["01", "02", "03", "04", "05", "06"];
    const source = fakeSource({
      transactions: {
        "acc-2": months.map((month) => tx({
          id: `netflix-${month}`,
          accountId: "acc-2",
          connectionId: "conn-1",
          accountType: "CREDIT",
          accountSubtype: "CREDIT_CARD",
          localDate: `2025-${month}-05`,
          occurredAt: `2025-${month}-05T15:00:00.000Z`,
          amountCents: -5_590,
          description: "NETFLIX.COM",
          descriptionNorm: "NETFLIX COM",
        })),
      },
    });
    const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const result = await client.callTool({ name: "listRecurringPayments", arguments: {} });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);
    const payload = JSON.parse(content.text);

    assert.deepEqual(payload.debits, [{
      name: "NETFLIX COM",
      key: "NETFLIX COM",
      cadence: "monthly",
      status: "active",
      currency: "BRL",
      typicalAmount: "-55.90",
      latestAmount: "-55.90",
      amountChanged: false,
      lastDate: "2025-06-05",
      nextExpectedDate: "2025-07-05",
      occurrences: 6,
      transactionIds: ["netflix-06", "netflix-05", "netflix-04", "netflix-03", "netflix-02", "netflix-01"],
      accountIds: ["acc-2"],
      category: "01000000",
    }]);
    assert.deepEqual(payload.credits, []);
    assert.deepEqual(source.bank.calls.filter((call) => !/^(getAccounts|transactions):/.test(call)), []);

    await client.close();
    await server.close();
  });
});
