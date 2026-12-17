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

/**
 * Delivery as one filter cannot say it: the delivery subcategory, plus iFood
 * and Rappi wherever they are filed, minus iFood Mercado, which is groceries.
 * `acc-1` is the checking account and `acc-2` the card, both on `conn-1`.
 */
type Row = { readonly categoryId: string; readonly descriptionNorm: string; readonly amountCents: number };

function card(id: string, localDate: string, row: Row): Transaction {
  return bank(id, localDate, row, { accountId: "acc-2", accountType: "CREDIT", accountSubtype: "CREDIT_CARD" });
}

function bank(id: string, localDate: string, row: Row, fields: Partial<Transaction> = {}): Transaction {
  return tx({ id, accountId: "acc-1", connectionId: "conn-1", localDate, occurredAt: `${localDate}T15:00:00.000Z`, description: row.descriptionNorm, ...row, ...fields });
}

const ROWS: readonly Transaction[] = [
  card("ifood-1", "2026-05-10", { categoryId: "11020000", descriptionNorm: "IFOOD *RESTAURANTE X", amountCents: -4_500 }),
  card("rappi", "2026-05-11", { categoryId: "11020000", descriptionNorm: "RAPPI", amountCents: -3_000 }),
  card("delivery-other", "2026-05-12", { categoryId: "11020000", descriptionNorm: "ZE DELIVERY", amountCents: -2_500 }),
  bank("ifood-pix", "2026-05-13", { categoryId: "05000000", descriptionNorm: "PIX ENVIADO IFOOD", amountCents: -6_000 }, { document: "55555555000155", paymentMethod: "PIX" }),
  card("mercado-1", "2026-05-14", { categoryId: "11010000", descriptionNorm: "IFOOD MERCADO SP", amountCents: -8_000 }),
  card("mercado-2", "2026-05-15", { categoryId: "11020000", descriptionNorm: "IFOOD MERCADO RJ", amountCents: -2_000 }),
  card("restaurant", "2026-05-16", { categoryId: "11010000", descriptionNorm: "RESTAURANTE BOM", amountCents: -5_000 }),
  bank("card-bill", "2026-05-20", { categoryId: "05100000", descriptionNorm: "PAGAMENTO FATURA", amountCents: -50_000 }),
  card("card-bill-in", "2026-05-20", { categoryId: "05100000", descriptionNorm: "PAGAMENTO RECEBIDO", amountCents: 50_000 }),
  card("delivery-apr", "2026-04-10", { categoryId: "11020000", descriptionNorm: "RAPPI", amountCents: -3_500 }),
];

const DELIVERY = {
  any: [{ category: "11020000" }, { regex: "ifood|rappi" }],
  exclude: [{ text: "ifood mercado" }],
};

const MAY = { startDate: "2026-05-01", endDate: "2026-05-31" };
const APRIL = { startDate: "2026-04-01", endDate: "2026-04-30" };

type Payload = Record<string, unknown> & {
  readonly spent: string;
  readonly groups: readonly Record<string, unknown>[];
  readonly transactions: readonly Record<string, unknown>[];
  readonly cursor?: string;
};

async function connect(rows: readonly Transaction[] = ROWS) {
  const transactions = {
    "acc-1": rows.filter((row) => row.accountId === "acc-1"),
    "acc-2": rows.filter((row) => row.accountId === "acc-2"),
  };
  const source = fakeSource({ connections: [connection("conn-1")], accounts: { "conn-1": [account("acc-1"), creditCard("acc-2")] }, transactions });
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
  return { client, call, raw, close };
}

function ids(payload: Payload): readonly string[] {
  return payload.transactions.map((row) => String(row["id"])).sort();
}

function cents(decimal: string): number {
  return Math.round(Number(decimal) * 100);
}

describe("match end to end", () => {
  it("lists delivery rows and iFood PIX payments but no iFood Mercado row", async () => {
    const { call, close } = await connect();
    try {
      const listed = await call("listTransactions", { ...MAY, match: DELIVERY, limit: 100 });
      assert.deepEqual(ids(listed), ["delivery-other", "ifood-1", "ifood-pix", "rappi"]);
    } finally {
      await close();
    }
  });

  it("pages the matching rows in SQL, and refuses a cursor under another match", async () => {
    const { call, raw, close } = await connect();
    try {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page: Payload = await call("listTransactions", { ...MAY, match: DELIVERY, limit: 2, ...(cursor === undefined ? {} : { cursor }) }); // eslint-disable-line no-restricted-syntax -- an optional key in a test call
        assert.ok(page.transactions.length <= 2);
        seen.push(...page.transactions.map((row) => String(row["id"])));
        cursor = page.cursor;
      } while (cursor !== undefined);
      assert.deepEqual([...seen].sort(), ["delivery-other", "ifood-1", "ifood-pix", "rappi"]);
      assert.equal(new Set(seen).size, seen.length);

      const first = await call("listTransactions", { ...MAY, match: DELIVERY, limit: 2 });
      assert.ok(first.cursor !== undefined);
      const refused = await raw("listTransactions", { ...MAY, match: { any: [{ regex: "ifood" }] }, limit: 2, cursor: first.cursor });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /^Invalid transaction cursor/u);
    } finally {
      await close();
    }
  });

  it("totals exactly the listed rows in summarizeTransactions", async () => {
    const { call, close } = await connect();
    try {
      const listed = await call("listTransactions", { ...MAY, match: DELIVERY, limit: 100 });
      const summary = await call("summarizeTransactions", { ...MAY, match: DELIVERY });
      const listedCents = listed.transactions.reduce((sum, row) => sum - cents(String(row["amount"])), 0);
      assert.equal(summary.spent, "160.00");
      assert.equal(cents(summary.spent), listedCents);
      assert.equal(summary.groups.reduce((sum, group) => sum + Number(group["count"]), 0), 4);
    } finally {
      await close();
    }
  });

  it("compares two months with the match exactly as two summaries would", async () => {
    const { call, close } = await connect();
    try {
      const comparison = await call("compareSpending", { periodA: APRIL, periodB: MAY, match: DELIVERY });
      const april = await call("summarizeTransactions", { ...APRIL, match: DELIVERY });
      const may = await call("summarizeTransactions", { ...MAY, match: DELIVERY });
      const periods = comparison as unknown as { readonly periodA: { readonly spent: string }; readonly periodB: { readonly spent: string } };
      assert.equal(periods.periodA.spent, april.spent);
      assert.equal(periods.periodB.spent, may.spent);
      assert.equal(april.spent, "35.00");
      assert.equal(may.spent, "160.00");
    } finally {
      await close();
    }
  });

  it("keeps money set aside apart under a match, and compares it exactly as two summaries would", async () => {
    const setAside = [
      bank("invest-in", "2026-05-03", { categoryId: "03000000", descriptionNorm: "APLICACAO CDB IFOOD", amountCents: -20_000 }),
      bank("pot-out", "2026-04-08", { categoryId: "05060000", descriptionNorm: "DINHEIRO RETIRADO IFOOD", amountCents: 3_000 }, { operationType: "TRANSFERENCIA_SALDO_RESERVADO" }),
    ];
    const { call, close } = await connect([...ROWS, ...setAside]);
    try {
      const comparison = await call("compareSpending", { periodA: APRIL, periodB: MAY, match: DELIVERY });
      const april = await call("summarizeTransactions", { ...APRIL, match: DELIVERY });
      const may = await call("summarizeTransactions", { ...MAY, match: DELIVERY });
      const periods = comparison as unknown as { readonly periodA: Record<string, unknown>; readonly periodB: Record<string, unknown> };
      assert.equal(may.spent, "160.00");
      assert.equal(april.spent, "35.00");
      assert.deepEqual(may["saved"], { deposited: "200.00", withdrawn: "0.00", net: "200.00" });
      assert.deepEqual(april["saved"], { deposited: "0.00", withdrawn: "30.00", net: "-30.00" });
      assert.deepEqual([periods.periodA["spent"], periods.periodA["saved"]], [april.spent, april["saved"]]);
      assert.deepEqual([periods.periodB["spent"], periods.periodB["saved"]], [may.spent, may["saved"]]);
    } finally {
      await close();
    }
  });

  it("ANDs the match with the other filters", async () => {
    const { call, close } = await connect();
    try {
      const listed = await call("listTransactions", { ...MAY, match: DELIVERY, categories: ["11000000"], limit: 100 });
      assert.deepEqual(ids(listed), ["delivery-other", "ifood-1", "rappi"]);
    } finally {
      await close();
    }
  });

  it("refuses a regex that does not compile, naming the condition by its path (the SDK validates the schema first)", async () => {
    const { raw, close } = await connect();
    try {
      const result = await raw("summarizeTransactions", { ...MAY, match: { any: [{ category: "11020000" }, { regex: "(" }] } });
      assert.equal(result.isError, true);
      assert.match(result.text, /does not compile: Invalid regular expression/u);
      assert.match(result.text, /"match",\s*"any",\s*1,\s*"regex"/u);
    } finally {
      await close();
    }
  });

  it("lists previewSpendingGroup and previews the match with the current month equal to its summary by purchase date", async () => {
    const today = todayIn({ now: () => new Date() });
    const month = today.slice(0, 7);
    const firstDay = `${month}-01`;
    const { client, call, close } = await connect([
      card("now-ifood", firstDay, { categoryId: "11020000", descriptionNorm: "IFOOD *RESTAURANTE X", amountCents: -4_500 }),
      card("now-mercado", firstDay, { categoryId: "11010000", descriptionNorm: "IFOOD MERCADO SP", amountCents: -8_000 }),
    ]);
    try {
      const tools = await client.listTools();
      assert.ok(tools.tools.some((tool) => tool.name === "previewSpendingGroup"));

      const previewed = await call("previewSpendingGroup", { match: DELIVERY }) as unknown as { readonly months: readonly Record<string, unknown>[] };
      assert.equal(previewed.months.length, 7);
      const current = previewed.months.at(-1);
      assert.equal(current?.["month"], month);
      assert.equal(current["partial"], true);
      assert.equal(previewed.months.filter((entry) => entry["partial"] === true).length, 1);

      const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
      const summary = await call("summarizeTransactions", { startDate: firstDay, endDate: `${month}-${String(lastDay)}`, match: DELIVERY, cardsBy: "date" });
      assert.equal(current["spent"], summary.spent);
      assert.equal(summary.spent, "45.00");
    } finally {
      await close();
    }
  });
});
