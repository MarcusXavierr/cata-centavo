import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { Account } from "../../src/core/account.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { createServer } from "../../src/mcp/server.ts";
import { account, connection } from "../fakes/fake-bank.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { tx } from "../fakes/transaction-builder.ts";

/**
 * Card account `card-a` has the holder's card (`1111`), two more cards
 * (`2222`, `3333`), a single-use number (`4444`) and a bill-payment credit
 * with no card number. Card account `card-b` has no credit details and one
 * card (`9999`). `chk` is a checking account. October only has `1111` and
 * `2222`. Every value is synthetic.
 */
function cardAccount(id: string, credit: Account["credit"]): Account {
  return account(id, { institution: "Banco Teste", name: `Cartão ${id}`, type: "CREDIT", subtype: "CREDIT_CARD", credit });
}

const CARD_A = cardAccount("card-a", { limitCents: 500_000, availableLimitCents: 400_000, balanceCloseDate: null, balanceDueDate: null, brand: "Visa", holderLastFour: "1111" });
const CARD_B = cardAccount("card-b", null);
const CHECKING = account("chk", { institution: "Banco Teste", name: "Conta" });

/** Purchases on one card: the account and the last four the rows carry (`null` for no number). */
function on(accountId: string, cardLastFour: string | null) {
  return (id: string, localDate: string, amountCents: number): Transaction => tx({
    id, accountId, localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, cardLastFour,
    accountType: "CREDIT", accountSubtype: "CREDIT_CARD", categoryId: "11000000", descriptionNorm: `LOJA ${id.toUpperCase()}`,
  });
}

const HOLDER = on("card-a", "1111");
const ANA = on("card-a", "2222");

function checking(id: string, localDate: string, amountCents: number, fields: Partial<Transaction> = {}): Transaction {
  return tx({ id, accountId: "chk", localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, categoryId: "11000000", ...fields });
}

const ROWS: readonly Transaction[] = [
  HOLDER("h-1", "2026-11-03", -10_000),
  HOLDER("h-2", "2026-11-12", -5_000),
  HOLDER("h-3", "2026-11-20", -2_000),
  ANA("ana-1", "2026-11-05", -4_000),
  ANA("ana-2", "2026-11-18", -1_500),
  on("card-a", "3333")("x-1", "2026-11-09", -3_000),
  on("card-a", "4444")("v-1", "2026-11-22", -999),
  { ...on("card-a", null)("pay-a", "2026-11-10", 20_000), categoryId: "05100000", descriptionNorm: "PAGAMENTO RECEBIDO" },
  on("card-b", "9999")("b-1", "2026-11-14", -7_000),
  checking("chk-buy", "2026-11-06", -1_200),
  checking("chk-pix", "2026-11-15", -3_000, { paymentMethod: "PIX", document: "12345678909" }),
  HOLDER("h-oct", "2026-10-15", -3_000),
  ANA("ana-oct", "2026-10-20", -2_500),
];

const NOVEMBER = { startDate: "2026-11-01", endDate: "2026-11-30" };

type Payload = Record<string, unknown> & {
  readonly spent: string;
  readonly received: string;
  readonly groups: readonly Record<string, unknown>[];
  readonly transactions: readonly Record<string, unknown>[];
};

async function connect(rows: readonly Transaction[] = ROWS) {
  const accounts = [CHECKING, CARD_A, CARD_B];
  const transactions = Object.fromEntries(accounts.map(({ id }) => [id, rows.filter((row) => row.accountId === id)]));
  const source = fakeSource({ connections: [connection("conn-1")], accounts: { "conn-1": accounts }, transactions });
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
  return { call, raw, close };
}

function ids(payload: Payload): readonly string[] {
  return payload.transactions.map((row) => String(row["id"])).sort();
}

describe("filtering spending by card", () => {
  const CARDS: readonly { readonly lastFour: string; readonly ids: readonly string[]; readonly spent: string }[] = [
    { lastFour: "1111", ids: ["h-1", "h-2", "h-3"], spent: "170.00" },
    { lastFour: "2222", ids: ["ana-1", "ana-2"], spent: "55.00" },
    { lastFour: "3333", ids: ["x-1"], spent: "30.00" },
    { lastFour: "4444", ids: ["v-1"], spent: "9.99" },
    { lastFour: "none", ids: ["pay-a"], spent: "0.00" },
  ];

  for (const card of CARDS) {
    it(`lists and totals only card-a's rows on ${card.lastFour}`, async () => {
      const { call, close } = await connect();
      try {
        const match = { any: [{ accountId: "card-a", cardLastFour: card.lastFour }] };
        const listed = await call("listTransactions", { ...NOVEMBER, match, limit: 100 });
        assert.deepEqual(ids(listed), card.ids);
        const summary = await call("summarizeTransactions", { ...NOVEMBER, match, cardsBy: "date" });
        assert.equal(summary.spent, card.spent);
      } finally {
        await close();
      }
    });
  }

  it("reads a punctuated last four as its digits", async () => {
    const { call, close } = await connect();
    try {
      const listed = await call("listTransactions", { ...NOVEMBER, match: { any: [{ accountId: "card-a", cardLastFour: " 1-111" }] }, limit: 100 });
      assert.deepEqual(ids(listed), ["h-1", "h-2", "h-3"]);
    } finally {
      await close();
    }
  });

  it("keeps the checking account's rows when a card is excluded", async () => {
    const { call, close } = await connect();
    try {
      const match = { any: [{ accountId: "chk" }, { accountId: "card-a" }], exclude: [{ cardLastFour: "2222" }] };
      const listed = await call("listTransactions", { ...NOVEMBER, match, limit: 100 });
      assert.deepEqual(ids(listed), ["chk-buy", "chk-pix", "h-1", "h-2", "h-3", "pay-a", "v-1", "x-1"]);
    } finally {
      await close();
    }
  });

  for (const value of ["12345", "12a4"]) {
    it(`refuses ${value} as a last four, naming the condition by its path`, async () => {
      const { raw, close } = await connect();
      try {
        const result = await raw("summarizeTransactions", { ...NOVEMBER, match: { any: [{ cardLastFour: value }] } });
        assert.equal(result.isError, true);
        assert.match(result.text, /must be the last 4 digits of a card, or \\"none\\" for rows without a card number/u);
        assert.match(result.text, /"match",\s*"any",\s*0,\s*"cardLastFour"/u);
      } finally {
        await close();
      }
    });
  }
});
