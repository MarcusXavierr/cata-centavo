import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { bill } from "../fakes/bill-builder.ts";
import { account, connection, investmentPosition } from "../fakes/fake-bank.ts";
import { tx } from "../fakes/transaction-builder.ts";
import { normalizeDescription } from "../../src/core/description.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { ACTIVE_LOAN, loanRequests, OVERDRAFT, pluggyLoanSource, SETTLED_LOAN } from "../fakes/pluggy-loans.ts";
import {
  HELD_CDB,
  HELD_CDB_BUY,
  HELD_CDB_SELL,
  HELD_FUND,
  HELD_FUND_BUY,
  HELD_STOCK,
  investmentHistory,
  investmentTransactionRequests,
  pluggyInvestmentSource,
  WITHDRAWN_CDB,
  WITHDRAWN_CDB_BUY,
  WITHDRAWN_CDB_SELL,
  WITHDRAWN_TREASURY,
} from "../fakes/pluggy-investments.ts";
import { createServer } from "../../src/mcp/server.ts";

describe("MCP server", () => {
  for (const [name, source] of [
    ["a working configuration", fakeSource()],
    ["a broken configuration", { ok: false as const, problems: ["PLUGGY_CLIENT_SECRET is missing or empty."] }],
  ] as const) {
    it(`sends instructions at initialize with ${name}, short enough to read every session`, async () => {
      const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-client", version: "0.0.0" });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        const instructions = client.getInstructions();
        assert.equal(typeof instructions, "string");
        assert.match(instructions ?? "", /getSpendingGroupsStatus/u);
        assert.match(instructions ?? "", /`saved`/u);
        assert.match(instructions ?? "", /previewSpendingGroup/u);
        assert.match(instructions ?? "", /`listCards`.*`saveCard`/u);
        assert.match(instructions ?? "", /`holder`/u);
        assert.doesNotMatch(instructions ?? "", new RegExp(["get", "Transactions\\b"].join(""), "u"));
        assert.ok((instructions ?? "").split(/\s+/u).length <= 250, String((instructions ?? "").split(/\s+/u).length));
      } finally {
        await client.close();
      }
    });
  }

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
      "compareSpending",
      "getTransactionDetails",
      "getInvestments",
      "getLoans",
      "listInvestmentTransactions",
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
      "previewSpendingGroup",
      "saveSpendingGroup",
      "updateSpendingGroup",
      "deleteSpendingGroup",
      "listSpendingGroups",
      "getSpendingGroupsStatus",
      "saveCard",
      "updateCard",
      "deleteCard",
      "listCards",
    ]);
    for (const name of ["summarizeTransactions", "listTransactions"]) {
      const properties = result.tools.find((tool) => tool.name === name)?.inputSchema.properties as Record<string, { type?: string }> | undefined;
      assert.equal(properties?.["search"]?.type, "string", name);
    }
    const getProperties = result.tools.find((tool) => tool.name === "summarizeTransactions")?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined;
    assert.deepEqual(getProperties?.["groupBy"]?.enum, ["category", "month", "merchant", "counterparty", "account", "subcategory", "card"]);
    const compareProperties = result.tools.find((tool) => tool.name === "compareSpending")?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined;
    assert.deepEqual(compareProperties?.["groupBy"]?.enum, ["category", "month", "merchant", "counterparty", "account", "subcategory", "card"]);
    assert.deepEqual(getProperties?.["cardsBy"]?.enum, ["bill", "date"]);
    assert.deepEqual(compareProperties?.["cardsBy"]?.enum, ["bill", "date"]);

    await client.close();
    await server.close();
  });

  it("flags a connection that stopped syncing as stale through the assembled server", async () => {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 86_400_000);
    const server = createServer({
      source: fakeSource({ connections: [connection("conn-1", { status: "UPDATED", lastUpdatedAt: ninetyDaysAgo })] }),
      version: "0.0.0",
      log: fakeLogger(),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const result = await client.callTool({ name: "listSources", arguments: {} });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);
    const [source] = JSON.parse(content.text).sources;

    assert.equal(source.stale, true);
    assert.match(source.staleReason, /90 days/);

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

  it("keeps an own-account PIX out of the totals and leaves a PIX to someone else in them", async () => {
    const owner = { document: "12345678909", documentType: "CPF", taxNumber: null };
    const connectionOf: Readonly<Record<string, string>> = { "acc-1": "conn-1", "acc-1b": "conn-1", "acc-2": "conn-2" };
    const pix = (id: string, accountId: string, amountCents: number, document: string) => tx({
      id, accountId, connectionId: connectionOf[accountId] ?? "", localDate: "2026-05-10", amountCents, document,
      categoryId: "05000000", paymentMethod: "PIX", description: "PIX", descriptionNorm: "PIX",
    });
    const source = fakeSource({
      connections: [connection("conn-1"), connection("conn-2")],
      accounts: {
        "conn-1": [account("acc-1", { connectionId: "conn-1" }), account("acc-1b", { connectionId: "conn-1" })],
        "conn-2": [account("acc-2", { connectionId: "conn-2" })],
      },
      identities: { "conn-1": owner, "conn-2": owner },
      transactions: {
        "acc-1": [pix("own-out", "acc-1", -50_000, "12345678909")],
        "acc-1b": [pix("third-party", "acc-1b", -10_000, "98765432100")],
        "acc-2": [pix("own-in", "acc-2", 50_000, "12345678909"), { ...pix("own-pix-leaf", "acc-2", -20_000, "12345678909"), categoryId: "05070000" }],
      },
    });
    const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: { startDate: "2026-05-01", endDate: "2026-05-31", ...args } });
      const content = (result.content as { type: "text"; text: string }[])[0];
      assert.ok(content !== undefined);
      assert.notEqual(result.isError, true, content.text);
      return JSON.parse(content.text);
    };

    const totals = await call("summarizeTransactions", {});
    const listed = await call("listTransactions", { limit: 100 });

    assert.equal(totals.spent, "100.00");
    assert.equal(totals.received, "0.00");
    const byId = new Map(listed.transactions.map((row: { id: string }) => [row.id, row]));
    for (const id of ["own-out", "own-in", "own-pix-leaf"]) {
      assert.deepEqual(pick(byId.get(id)), { category: "04000000", categorySrc: "identity" }, id);
      assert.equal("subcategory" in (byId.get(id) as object), false, `${id}: the identity branch carries no subcategory, whatever Pluggy's leaf`);
    }
    assert.equal((byId.get("third-party") as { categorySrc: string }).categorySrc, "pluggy");
    assert.equal(source.bank.calls.filter((entry) => entry === "identity:conn-1").length, 1);
    assert.equal(source.bank.calls.filter((entry) => entry === "identity:conn-2").length, 1);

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

  it("invokes listInvestmentTransactions through the assembled server and the real Pluggy client", async () => {
    const { source, fetch } = pluggyInvestmentSource({ "conn-1": investmentHistory() });
    const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const result = await client.callTool({ name: "listInvestmentTransactions", arguments: {} });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);

    assert.equal(result.isError, undefined, content.text);
    assert.deepEqual(
      [...investmentTransactionRequests(fetch)].sort(),
      [HELD_CDB, WITHDRAWN_CDB, HELD_FUND, HELD_STOCK, WITHDRAWN_TREASURY]
        .map(({ id }) => `/investments/${id}/transactions?pageSize=500&page=1`)
        .sort(),
    );
    const onConnection = { connectionId: "conn-1", institution: "Nubank", currency: "BRL" };
    const heldCdb = { positionId: HELD_CDB.id, positionName: "CDB Bank A 2028", positionType: "FIXED_INCOME", subtype: "CDB" };
    const withdrawnCdb = { positionId: WITHDRAWN_CDB.id, positionName: "CDB Bank B 2026", positionType: "FIXED_INCOME", subtype: "CDB" };
    assert.deepEqual(JSON.parse(content.text), {
      movements: [
        { id: HELD_CDB_SELL.id, date: "2026-09-15", type: "sell", gross: "1000.00", net: "948.50", incomeTax: "51.50", ...heldCdb, ...onConnection },
        {
          id: WITHDRAWN_CDB_SELL.id,
          date: "2026-06-30",
          type: "sell",
          gross: "2000.00",
          net: "1930.00",
          incomeTax: "50.00",
          iof: "20.00",
          ...withdrawnCdb,
          ...onConnection,
        },
        {
          id: HELD_FUND_BUY.id,
          date: "2026-03-05",
          type: "buy",
          gross: "500.00",
          description: "Scheduled contribution",
          positionId: HELD_FUND.id,
          positionName: "Fixed Income Fund C",
          positionType: "MUTUAL_FUND",
          subtype: "FIXED_INCOME_FUND",
          ...onConnection,
        },
        { id: HELD_CDB_BUY.id, date: "2026-02-10", type: "buy", gross: "1000.00", net: "1000.00", ...heldCdb, ...onConnection },
        { id: WITHDRAWN_CDB_BUY.id, date: "2026-01-20", type: "buy", gross: "2000.00", net: "2000.00", ...withdrawnCdb, ...onConnection },
      ],
      totals: [
        { currency: "BRL", type: "buy", count: 3, gross: "3500.00", incomeTax: "0.00", iof: "0.00", netMissing: 1 },
        { currency: "BRL", type: "sell", count: 2, gross: "3000.00", incomeTax: "101.50", iof: "20.00", net: "2878.50" },
      ],
      totalMovements: 5,
      hasMore: false,
      noHistoryFromBank: [
        { positionId: HELD_STOCK.id, name: "ABCD3", type: "EQUITY", subtype: "STOCK", connectionId: "conn-1", institution: "Nubank" },
        {
          positionId: WITHDRAWN_TREASURY.id,
          name: "Treasury Selic 2026",
          type: "FIXED_INCOME",
          subtype: "TREASURY",
          connectionId: "conn-1",
          institution: "Nubank",
          withdrawn: true,
        },
      ],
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
    assert.deepEqual(source.bank.calls.filter((call) => !/^(getAccounts|transactions|bills|identity):/.test(call)), []);

    await client.close();
    await server.close();
  });

  it("compares two periods end to end: the change is the difference of two summarizeTransactions calls, new and gone merchants are labelled, days are counted", async () => {
    type Row = { readonly id: string; readonly localDate: string; readonly description: string; readonly amountCents: number; readonly categoryId: string };
    const row = ({ id, localDate, description, amountCents, categoryId }: Row) => tx({
      id, accountId: "acc-1", connectionId: "conn-1", localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, description,
      descriptionNorm: normalizeDescription(description), categoryId,
    });
    const neither = (prefix: string, localDate: string) => [
      row({ id: `${prefix}-own`, localDate, description: "TRANSFERENCIA MESMA TITULARIDADE", amountCents: -50_000, categoryId: "04000000" }),
      row({ id: `${prefix}-bill`, localDate, description: "PAGAMENTO FATURA", amountCents: -20_000, categoryId: "05100000" }),
      tx({ id: `${prefix}-bill-in`, accountId: "acc-2", connectionId: "conn-1", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents: 20_000, categoryId: "05100000" }),
      row({ id: `${prefix}-salary`, localDate, description: "SALARIO", amountCents: 500_000, categoryId: "01000000" }),
    ];
    const transactions = [
      row({ id: "a-ifood-1", localDate: "2025-10-05", description: "IFOOD", amountCents: -4_000, categoryId: "11000000" }),
      row({ id: "a-ifood-2", localDate: "2025-10-20", description: "IFOOD", amountCents: -2_500, categoryId: "11000000" }),
      row({ id: "a-uber", localDate: "2025-10-08", description: "UBER", amountCents: -3_000, categoryId: "19000000" }),
      ...neither("a", "2025-10-12"),
      row({ id: "b-ifood", localDate: "2025-11-03", description: "IFOOD", amountCents: -7_000, categoryId: "11000000" }),
      row({ id: "b-netflix", localDate: "2025-11-05", description: "NETFLIX", amountCents: -5_590, categoryId: "09000000" }),
      row({ id: "b-late", localDate: "2025-11-20", description: "IFOOD", amountCents: -9_999, categoryId: "11000000" }),
      ...neither("b", "2025-11-12"),
    ];
    const onAccount = (accountId: string) => transactions.filter((entry) => entry.accountId === accountId);
    const server = createServer({ source: fakeSource({ transactions: { "acc-1": onAccount("acc-1"), "acc-2": onAccount("acc-2") } }), version: "0.0.0", log: fakeLogger() });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const content = (result.content as { type: "text"; text: string }[])[0];
      assert.ok(content !== undefined);
      assert.notEqual(result.isError, true, content.text);
      return JSON.parse(content.text);
    };
    const cents = (decimal: string): number => Math.round(Number(decimal) * 100);
    const october = { startDate: "2025-10-01", endDate: "2025-10-31" };
    const firstHalf = { startDate: "2025-11-01", endDate: "2025-11-15" };

    const compared = await call("compareSpending", { periodA: october, periodB: firstHalf, groupBy: "merchant" });
    const summaryA = await call("summarizeTransactions", { ...october, groupBy: "merchant" });
    const summaryB = await call("summarizeTransactions", { ...firstHalf, groupBy: "merchant" });

    assert.equal(compared.periodA.spent, summaryA.spent);
    assert.equal(compared.periodB.spent, summaryB.spent);
    assert.equal(cents(compared.change), cents(summaryB.spent) - cents(summaryA.spent));
    assert.deepEqual(compared.groups.find((group: { merchant?: string }) => group.merchant === "NETFLIX"), {
      merchant: "NETFLIX", label: "NETFLIX", status: "new", spentA: "0.00", spentB: "55.90", change: "55.90",
    });
    assert.deepEqual(compared.groups.find((group: { merchant?: string }) => group.merchant === "UBER"), {
      merchant: "UBER", label: "UBER", status: "gone", spentA: "30.00", spentB: "0.00", change: "-30.00",
    });
    const { cardsByNote, ...periodB } = compared.periodB;
    assert.deepEqual(compared.periodA, { from: "2025-10-01", to: "2025-10-31", days: 31, spent: "95.00", spentPerDay: "3.06", cardsBy: "bill",
      cards: [{ accountId: "acc-2", label: "Nubank · Account acc-2" }],
    });
    assert.deepEqual(periodB, { from: "2025-11-01", to: "2025-11-15", days: 15, spent: "125.90", spentPerDay: "8.39", cardsBy: "date" });
    assert.match(cardsByNote, /whole calendar months/u);
    assert.equal(compared.groups.length, 3);

    await client.close();
    await server.close();
  });

  it("counts a card purchase by the bill it landed on, end to end, and compareSpending still equals two summaries", async () => {
    const card = (id: string, localDate: string, amountCents: number, billId: string) => tx({
      id, accountId: "acc-2", connectionId: "conn-1", accountType: "CREDIT", accountSubtype: "CREDIT_CARD",
      localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, categoryId: "11000000", billId,
    });
    const source = fakeSource({
      transactions: {
        "acc-1": [tx({ id: "pix", localDate: "2025-11-10", occurredAt: "2025-11-10T15:00:00.000Z", amountCents: -2_000, categoryId: "11000000" })],
        "acc-2": [
          card("sep-20", "2025-09-20", -1_000, "b-oct"),
          card("oct-20", "2025-10-20", -3_000, "b-nov"),
          card("nov-20", "2025-11-20", -10_000, "b-dec"),
          card("dec-03", "2025-12-03", -5_000, "b-dec"),
        ],
      },
      bills: {
        "acc-2": [
          bill({ id: "b-dec", closingDate: "2025-12-08", dueDate: "2025-12-15" }),
          bill({ id: "b-nov", closingDate: "2025-11-08", dueDate: "2025-11-15" }),
          bill({ id: "b-oct", closingDate: "2025-10-08", dueDate: "2025-10-15" }),
        ],
      },
    });
    const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const content = (result.content as { type: "text"; text: string }[])[0];
      assert.ok(content !== undefined);
      assert.notEqual(result.isError, true, content.text);
      return JSON.parse(content.text);
    };
    const october = { startDate: "2025-10-01", endDate: "2025-10-31" };
    const november = { startDate: "2025-11-01", endDate: "2025-11-30" };

    const compared = await call("compareSpending", { periodA: october, periodB: november });
    const summaryA = await call("summarizeTransactions", october);
    const summaryB = await call("summarizeTransactions", november);

    assert.equal(compared.periodA.spent, summaryA.spent);
    assert.equal(compared.periodB.spent, summaryB.spent);
    assert.equal(compared.periodA.spent, "30.00");
    assert.equal(compared.periodB.spent, "170.00");
    assert.deepEqual(compared.periodB.cards[0].billWindow, { from: "2025-11-09", to: "2025-12-08", days: 30 });

    await client.close();
    await server.close();
  });
});

function pick(row: unknown): { readonly category: unknown; readonly categorySrc: unknown } {
  const { category, categorySrc } = row as { category: unknown; categorySrc: unknown };
  return { category, categorySrc };
}
