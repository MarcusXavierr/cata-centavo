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
 * Card account `card-a` has the account owner's card (`1111`), two more cards
 * (`2222`, `3333`), a single-use number (`4444`) and a bill-payment credit
 * with no card number. Card account `card-b` has no credit details and one
 * card (`9999`). `chk` is a checking account. October only has `1111` and
 * `2222`. Every value is synthetic.
 */
function cardAccount(id: string, credit: Account["credit"]): Account {
  return account(id, { institution: "Banco Teste", name: `Cartão ${id}`, type: "CREDIT", subtype: "CREDIT_CARD", credit });
}

const CARD_A = cardAccount("card-a", { limitCents: 500_000, availableLimitCents: 400_000, balanceCloseDate: null, balanceDueDate: null, brand: "Visa", ownCardLastFour: "1111" });
const CARD_B = cardAccount("card-b", null);
const CHECKING = account("chk", { institution: "Banco Teste", name: "Conta" });

/** Purchases on one card: the account and the last four the rows carry (`null` for no number). */
function on(accountId: string, cardLastFour: string | null) {
  return (id: string, localDate: string, amountCents: number): Transaction => tx({
    id, accountId, localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, cardLastFour,
    accountType: "CREDIT", accountSubtype: "CREDIT_CARD", categoryId: "11000000", descriptionNorm: `LOJA ${id.toUpperCase()}`,
  });
}

const OWN_CARD = on("card-a", "1111");
const ANA = on("card-a", "2222");

function checking(id: string, localDate: string, amountCents: number, fields: Partial<Transaction> = {}): Transaction {
  return tx({ id, accountId: "chk", localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, categoryId: "11000000", ...fields });
}

const ROWS: readonly Transaction[] = [
  OWN_CARD("h-1", "2026-11-03", -10_000),
  OWN_CARD("h-2", "2026-11-12", -5_000),
  OWN_CARD("h-3", "2026-11-20", -2_000),
  ANA("ana-1", "2026-11-05", -4_000),
  ANA("ana-2", "2026-11-18", -1_500),
  on("card-a", "3333")("x-1", "2026-11-09", -3_000),
  on("card-a", "4444")("v-1", "2026-11-22", -999),
  { ...on("card-a", null)("pay-a", "2026-11-10", 20_000), categoryId: "05100000", descriptionNorm: "PAGAMENTO RECEBIDO" },
  on("card-b", "9999")("b-1", "2026-11-14", -7_000),
  checking("chk-buy", "2026-11-06", -1_200),
  checking("chk-pix", "2026-11-15", -3_000, { paymentMethod: "PIX", document: "12345678909" }),
  OWN_CARD("h-oct", "2026-10-15", -3_000),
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

type Cards = {
  readonly namedCards: readonly Record<string, unknown>[];
  readonly cards: readonly Record<string, unknown>[];
};

const ANA_CARD = { name: "Cartão da Ana", type: "adicional", cards: [{ accountId: "card-a", lastFour: "2222" }, { accountId: "card-a", lastFour: "3333" }] };

async function cardsOf(call: (name: string, args: Record<string, unknown>) => Promise<Payload>): Promise<Cards> {
  return await call("listCards", {}) as unknown as Cards;
}

async function savedCard(call: (name: string, args: Record<string, unknown>) => Promise<Payload>, input: Record<string, unknown> = ANA_CARD): Promise<Record<string, unknown>> {
  const saved = await call("saveCard", input);
  assert.equal(saved["created"], true);
  return saved["card"] as Record<string, unknown>;
}

describe("naming cards", () => {
  it("lists every card number seen on a card account, marking the own card, before anything is named", async () => {
    const { call, close } = await connect();
    try {
      const listed = await cardsOf(call);
      assert.deepEqual(listed.namedCards, []);
      assert.deepEqual(listed.cards, [
        { accountId: "card-a", account: "Banco Teste · Cartão card-a", lastFour: "1111", ownCard: true, rows: 4, firstSeen: "2026-10-15", lastSeen: "2026-11-20" },
        { accountId: "card-a", account: "Banco Teste · Cartão card-a", lastFour: "2222", rows: 3, firstSeen: "2026-10-20", lastSeen: "2026-11-18" },
        { accountId: "card-a", account: "Banco Teste · Cartão card-a", lastFour: "3333", rows: 1, firstSeen: "2026-11-09", lastSeen: "2026-11-09" },
        { accountId: "card-a", account: "Banco Teste · Cartão card-a", lastFour: "4444", rows: 1, firstSeen: "2026-11-22", lastSeen: "2026-11-22" },
        { accountId: "card-a", account: "Banco Teste · Cartão card-a", rows: 1, firstSeen: "2026-11-10", lastSeen: "2026-11-10" },
        { accountId: "card-b", account: "Banco Teste · Cartão card-b", lastFour: "9999", rows: 1, firstSeen: "2026-11-14", lastSeen: "2026-11-14" },
      ]);
    } finally {
      await close();
    }
  });

  it("saves a name over two numbers, shows it in listCards and selects both numbers by name or by id in every tool", async () => {
    const { call, close } = await connect();
    try {
      const card = await savedCard(call);
      assert.match(String(card["id"]), /^card_[0-9a-f]{12}$/u);
      assert.deepEqual({ ...card, id: "x", createdAt: "t", updatedAt: "t" }, { id: "x", name: "Cartão da Ana", type: "adicional", members: ANA_CARD.cards, createdAt: "t", updatedAt: "t" });

      const listed = await cardsOf(call);
      assert.deepEqual(listed.namedCards, [card]);
      assert.deepEqual(listed.cards.filter((entry) => "name" in entry).map((entry) => [entry["lastFour"], entry["name"], entry["type"]]), [
        ["2222", "Cartão da Ana", "adicional"],
        ["3333", "Cartão da Ana", "adicional"],
      ]);

      for (const match of [{ any: [{ card: "cartao da ana" }] }, { any: [{ cardId: card["id"] }] }]) {
        const summary = await call("summarizeTransactions", { ...NOVEMBER, match, cardsBy: "date" });
        assert.equal(summary.spent, "85.00");
        assert.deepEqual(ids(await call("listTransactions", { ...NOVEMBER, match, limit: 100 })), ["ana-1", "ana-2", "x-1"]);
        const comparison = await call("compareSpending", { periodA: { startDate: "2026-10-01", endDate: "2026-10-31" }, periodB: NOVEMBER, match, cardsBy: "date" }) as unknown as Record<string, { readonly spent: string }>;
        assert.deepEqual([comparison["periodA"]?.spent, comparison["periodB"]?.spent], ["25.00", "85.00"]);
      }
    } finally {
      await close();
    }
  });

  it("keeps a saved group's total in step with the card's numbers, through a new number and a rename, by name and by id", async () => {
    const { call, raw, close } = await connect();
    try {
      const card = await savedCard(call);
      await call("saveSpendingGroup", { name: "Ana", purpose: "O cartão da Ana", match: { any: [{ card: "Cartão da Ana" }] } });
      await call("saveSpendingGroup", { name: "Ana id", purpose: "O cartão da Ana", match: { any: [{ cardId: card["id"] }] }, force: true });
      const groupTotal = async (group: string) => (await call("summarizeTransactions", { ...NOVEMBER, group })).spent;
      assert.deepEqual([await groupTotal("Ana"), await groupTotal("Ana id")], ["85.00", "85.00"]);
      const before = await call("listSpendingGroups", {});

      await call("updateCard", { id: card["id"], cards: [...ANA_CARD.cards, { accountId: "card-a", lastFour: "4444" }] });
      assert.deepEqual([await groupTotal("Ana"), await groupTotal("Ana id")], ["94.99", "94.99"]);
      assert.deepEqual(await call("listSpendingGroups", {}), before);

      const renamed = await call("updateCard", { id: card["id"], name: "Cartão da Bia" });
      assert.deepEqual(renamed["groupsRenamed"], ["Ana"]);
      assert.equal((renamed["card"] as Record<string, unknown>)["name"], "Cartão da Bia");
      assert.deepEqual([await groupTotal("Ana"), await groupTotal("Ana id")], ["94.99", "94.99"]);
      const groups = (await call("listSpendingGroups", {}))["groups"] as readonly Record<string, unknown>[];
      assert.deepEqual(groups.map((group) => [group["name"], group["match"], group["problem"]]), [
        ["Ana", { any: [{ card: "cartao da bia" }] }, undefined],
        ["Ana id", { any: [{ cardId: card["id"] }] }, undefined],
      ]);

      const old = await raw("summarizeTransactions", { ...NOVEMBER, match: { any: [{ card: "Cartão da Ana" }] } });
      assert.equal(old.isError, true);
      assert.equal(old.text, "Invalid transaction filters: match.any.0.card is not a named card; listCards shows them.");
    } finally {
      await close();
    }
  });

  it("refuses a number another card owns, a name another card has, an account that isn't a connected card and a repeated number", async () => {
    const { call, raw, close } = await connect();
    try {
      const card = await savedCard(call);
      const REFUSALS: readonly { readonly input: Record<string, unknown>; readonly expected: string }[] = [
        { input: { name: "Bia", type: "virtual", cards: [{ accountId: "card-a", lastFour: "2-222" }] }, expected: `The card ending 2222 on card-a is already saved as "Cartão da Ana" (${String(card["id"])}). Change that card with updateCard.` },
        { input: { name: "CARTAO DA ANA ", type: "virtual", cards: [{ accountId: "card-a", lastFour: "4444" }] }, expected: `A card named "Cartão da Ana" (${String(card["id"])}) already exists. Choose another name, or change that card with updateCard.` },
        { input: { name: "Conta", type: "virtual", cards: [{ accountId: "chk", lastFour: "4444" }] }, expected: "Invalid card: cards.0.accountId chk is not a connected credit card account." },
        { input: { name: "Sumiu", type: "virtual", cards: [{ accountId: "acc-unknown", lastFour: "4444" }] }, expected: "Invalid card: cards.0.accountId acc-unknown is not a connected credit card account." },
        { input: { name: "Dois", type: "virtual", cards: [{ accountId: "card-a", lastFour: "4444" }, { accountId: "card-a", lastFour: "4444" }] }, expected: "Invalid card: cards.1 repeats the card ending 4444 on card-a." },
      ];
      for (const { input, expected } of REFUSALS) {
        const result = await raw("saveCard", input);
        assert.equal(result.isError, true, JSON.stringify(input));
        assert.equal(result.text, expected);
      }
      const updated = await call("updateCard", { id: card["id"], cards: [{ accountId: "card-a", lastFour: "3333" }, { accountId: "card-a", lastFour: "2222" }] });
      assert.equal((updated["card"] as Record<string, unknown>)["name"], "Cartão da Ana");
      assert.equal((await cardsOf(call)).namedCards.length, 1);
    } finally {
      await close();
    }
  });

  it("deletes a name, leaving the groups that use it, by name or by id, with a problem until they are updated", async () => {
    const { call, raw, close } = await connect();
    try {
      const card = await savedCard(call);
      await call("saveSpendingGroup", { name: "Ana", purpose: "O cartão da Ana", match: { any: [{ card: "Cartão da Ana" }] } });
      await call("saveSpendingGroup", { name: "Ana id", purpose: "O cartão da Ana", match: { any: [{ cardId: card["id"] }] }, force: true });

      const deleted = await call("deleteCard", { id: card["id"] });
      assert.deepEqual(deleted, { id: card["id"], deleted: 1, groupsNaming: ["Ana", "Ana id"] });

      const groups = (await call("listSpendingGroups", {}))["groups"] as readonly Record<string, unknown>[];
      assert.deepEqual(groups.map((group) => [group["name"], group["problem"]]), [
        ["Ana", "match.any.0.card is not a named card; listCards shows them"],
        ["Ana id", "match.any.0.cardId is not a named card; listCards shows them"],
      ]);
      const refused = await raw("summarizeTransactions", { ...NOVEMBER, group: "Ana id" });
      assert.equal(refused.isError, true);
      assert.equal(refused.text, 'Spending group "Ana id" cannot be used: match.any.0.cardId is not a named card; listCards shows them. Fix it with updateSpendingGroup.');
      assert.deepEqual(await call("deleteCard", { id: card["id"] }), { id: card["id"], deleted: 0 });
      assert.deepEqual((await cardsOf(call)).namedCards, []);
    } finally {
      await close();
    }
  });

  it("keeps the own-card mark when another card is named, and shows a card the user called titular as such", async () => {
    const { call, close } = await connect();
    try {
      await savedCard(call, { name: "Meu cartão", type: "titular", cards: [{ accountId: "card-b", lastFour: "9999" }] });
      const listed = await cardsOf(call);
      const byNumber = new Map(listed.cards.map((entry) => [entry["lastFour"], entry]));
      assert.equal(byNumber.get("1111")?.["ownCard"], true);
      assert.deepEqual([byNumber.get("9999")?.["name"], byNumber.get("9999")?.["type"], "ownCard" in (byNumber.get("9999") ?? {})], ["Meu cartão", "titular", false]);
    } finally {
      await close();
    }
  });
});

type Group = Record<string, unknown>;

function cents(decimal: unknown): number {
  return Math.round(Number(decimal) * 100);
}

function sumOf(groups: readonly Group[], field: string): number {
  return groups.reduce((sum, group) => sum + cents(group[field]), 0);
}

function bucketOf(groups: readonly Group[], accountId: string, lastFour: string | null): Group | undefined {
  return groups.find((group) => group["accountId"] === accountId && (group["lastFour"] ?? null) === lastFour);
}

const BY_CARD = { ...NOVEMBER, groupBy: "card" };

describe("spending grouped by card", () => {
  it("gives one bucket per card, labels the own card, and a sem cartão bucket per account", async () => {
    const { call, close } = await connect();
    try {
      const summary = await call("summarizeTransactions", { ...BY_CARD, cardsBy: "date" });
      const shape = summary.groups.map(({ accountId, lastFour, ownCard, label, spent, received, count }) => ({ accountId, lastFour, ownCard, label, spent, received, count }));
      const A = "Banco Teste · Cartão card-a";
      assert.deepEqual(shape, [
        { accountId: "card-a", lastFour: "1111", ownCard: true, label: `${A} · final 1111 · titular`, spent: "170.00", received: "0.00", count: 3 },
        { accountId: "card-b", lastFour: "9999", ownCard: undefined, label: "Banco Teste · Cartão card-b · final 9999", spent: "70.00", received: "0.00", count: 1 },
        { accountId: "card-a", lastFour: "2222", ownCard: undefined, label: `${A} · final 2222`, spent: "55.00", received: "0.00", count: 2 },
        { accountId: "chk", lastFour: undefined, ownCard: undefined, label: "Banco Teste · Conta · sem cartão", spent: "42.00", received: "0.00", count: 2 },
        { accountId: "card-a", lastFour: "3333", ownCard: undefined, label: `${A} · final 3333`, spent: "30.00", received: "0.00", count: 1 },
        { accountId: "card-a", lastFour: "4444", ownCard: undefined, label: `${A} · final 4444`, spent: "9.99", received: "0.00", count: 1 },
        { accountId: "card-a", lastFour: undefined, ownCard: undefined, label: `${A} · sem cartão`, spent: "0.00", received: "0.00", count: 1 },
      ]);
      for (const group of summary.groups) {
        assert.ok(!("ownCard" in group) || group["ownCard"] === true);
        assert.ok(!("lastFour" in group) || typeof group["lastFour"] === "string");
      }
    } finally {
      await close();
    }
  });

  for (const cardsBy of ["bill", "date"]) {
    it(`adds up per account and overall, counting cards by ${cardsBy}`, async () => {
      const { call, close } = await connect();
      try {
        const summary = await call("summarizeTransactions", { ...BY_CARD, cardsBy });
        assert.equal(sumOf(summary.groups, "spent"), cents(summary.spent));
        assert.equal(sumOf(summary.groups, "received"), cents(summary.received));
        for (const accountId of ["card-a", "card-b", "chk"]) {
          const account = await call("summarizeTransactions", { ...NOVEMBER, cardsBy, match: { any: [{ accountId }] } });
          const buckets = summary.groups.filter((group) => group["accountId"] === accountId);
          assert.equal(sumOf(buckets, "spent"), cents(account.spent), accountId);
          assert.equal(sumOf(buckets, "received"), cents(account.received), accountId);
        }
      } finally {
        await close();
      }
    });
  }

  it("filters every bucket back to exactly its rows", async () => {
    const { call, close } = await connect();
    try {
      const summary = await call("summarizeTransactions", { ...BY_CARD, cardsBy: "date" });
      const buckets = summary.groups.filter((group) => group["accountId"] === "card-a");
      assert.equal(buckets.length, 5);
      for (const bucket of buckets) {
        const lastFour = bucket["lastFour"] ?? null;
        const match = { any: [{ accountId: "card-a", cardLastFour: lastFour ?? "none" }] };
        const listed = await call("listTransactions", { ...NOVEMBER, match, limit: 100 });
        assert.equal(listed.transactions.length, bucket["count"]);
        assert.deepEqual([...listed.transactions.map((row) => String(row["id"]))].sort(), [...(bucket["sampleIds"] as string[])].sort());
        const filtered = await call("summarizeTransactions", { ...NOVEMBER, match, cardsBy: "date" });
        assert.deepEqual([filtered.spent, filtered.received], [bucket["spent"], bucket["received"]]);
      }
    } finally {
      await close();
    }
  });

  it("lists the 20 cards that spent most and folds the rest into Outros, still adding up", async () => {
    const singleUse = Array.from({ length: 22 }, (_unused, index) => on("card-a", String(5000 + index))(`v-${String(index)}`, "2026-11-25", -(100 + index)));
    const { call, close } = await connect([...ROWS, ...singleUse]);
    try {
      const summary = await call("summarizeTransactions", { ...BY_CARD, cardsBy: "date" });
      assert.equal(summary.groups.length, 21);
      const others = summary.groups.at(-1);
      assert.equal(others?.["others"], true);
      assert.equal(others["label"], "Outros");
      assert.equal(sumOf(summary.groups, "spent"), cents(summary.spent));
      assert.equal(sumOf(summary.groups, "received"), cents(summary.received));
    } finally {
      await close();
    }
  });

  it("compares two months card by card, with the keys summarize gives", async () => {
    const { call, close } = await connect();
    try {
      const comparison = await call("compareSpending", { periodA: { startDate: "2026-10-01", endDate: "2026-10-31" }, periodB: NOVEMBER, groupBy: "card", cardsBy: "date" });
      const ownCard = bucketOf(comparison.groups, "card-a", "1111");
      assert.deepEqual(ownCard, { accountId: "card-a", lastFour: "1111", ownCard: true, label: "Banco Teste · Cartão card-a · final 1111 · titular", status: "changed", spentA: "30.00", spentB: "170.00", change: "140.00", changePercent: "466.7" });
      assert.equal(bucketOf(comparison.groups, "card-a", "3333")?.["status"], "new");
    } finally {
      await close();
    }
  });

  it("shows a named card as one bucket under its name and type, until the name is deleted", async () => {
    const { call, close } = await connect();
    try {
      const card = await savedCard(call);
      const named = await call("summarizeTransactions", { ...BY_CARD, cardsBy: "date" });
      const ana = named.groups.find((group) => group["card"] === "Cartão da Ana");
      assert.deepEqual(ana && { card: ana["card"], cardType: ana["cardType"], label: ana["label"], spent: ana["spent"], count: ana["count"] }, { card: "Cartão da Ana", cardType: "adicional", label: "Cartão da Ana · adicional", spent: "85.00", count: 3 });
      assert.ok(!("accountId" in (ana ?? {})) && !("lastFour" in (ana ?? {})));
      assert.equal(bucketOf(named.groups, "card-a", "2222"), undefined);
      assert.equal(bucketOf(named.groups, "card-a", "3333"), undefined);
      assert.equal(bucketOf(named.groups, "card-a", "1111")?.["ownCard"], true);
      assert.equal(sumOf(named.groups, "spent"), cents(named.spent));

      const compared = await call("compareSpending", { periodA: { startDate: "2026-10-01", endDate: "2026-10-31" }, periodB: NOVEMBER, groupBy: "card", cardsBy: "date" });
      const anaChange = compared.groups.find((group) => group["card"] === "Cartão da Ana");
      assert.deepEqual([anaChange?.["cardType"], anaChange?.["spentA"], anaChange?.["spentB"]], ["adicional", "25.00", "85.00"]);

      await call("deleteCard", { id: card["id"] });
      const unnamed = await call("summarizeTransactions", { ...BY_CARD, cardsBy: "date" });
      assert.equal(bucketOf(unnamed.groups, "card-a", "2222")?.["spent"], "55.00");
      assert.ok(unnamed.groups.every((group) => !("card" in group)));
    } finally {
      await close();
    }
  });

  it("shows a card the user named titular with that type", async () => {
    const { call, close } = await connect();
    try {
      await savedCard(call, { name: "Meu cartão", type: "titular", cards: [{ accountId: "card-b", lastFour: "9999" }] });
      const summary = await call("summarizeTransactions", { ...BY_CARD, cardsBy: "date" });
      const mine = summary.groups.find((group) => group["card"] === "Meu cartão");
      assert.deepEqual([mine?.["cardType"], mine?.["label"], mine?.["spent"]], ["titular", "Meu cartão · titular", "70.00"]);
    } finally {
      await close();
    }
  });
});
