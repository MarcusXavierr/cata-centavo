import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { GROUP_BY } from "../../src/core/aggregate.ts";
import type { Bill } from "../../src/core/bill.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { createServer } from "../../src/mcp/server.ts";
import { bill } from "../fakes/bill-builder.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { tx } from "../fakes/transaction-builder.ts";

/** `threeConnections()`: checking `acc-1/3/5` and cards `acc-2/4/6`, on `conn-1..3`. */
const CONNECTION_OF: ReadonlyMap<string, string> = new Map([
  ["acc-1", "conn-1"], ["acc-2", "conn-1"], ["acc-3", "conn-2"], ["acc-4", "conn-2"], ["acc-5", "conn-3"], ["acc-6", "conn-3"],
]);
const CARDS: ReadonlySet<string> = new Set(["acc-2", "acc-4", "acc-6"]);

type Row = { readonly id: string; readonly accountId: string; readonly localDate: string; readonly amountCents: number; readonly categoryId: string };

function row({ id, accountId, localDate, amountCents, categoryId }: Row): Transaction {
  const base = { id, accountId, connectionId: CONNECTION_OF.get(accountId) ?? "conn-1", localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, categoryId, description: id, descriptionNorm: id.toUpperCase() };
  if (CARDS.has(accountId)) {
    return tx({ ...base, accountType: "CREDIT", accountSubtype: "CREDIT_CARD", billId: `${accountId}-nov` });
  }
  return tx(base);
}

/**
 * The server reads the real clock, so every row is dated in the past.
 *
 * November 2026: a same-bank boleto, an automatic debit the card files as an
 * internal transfer, a cross-bank payment, two payments to cards that are not
 * connected, a purchase, a refund, groceries and a salary.
 */
const NOVEMBER: readonly Transaction[] = [
  row({ id: "purchase", accountId: "acc-2", localDate: "2026-11-05", amountCents: -30_000, categoryId: "11000000" }),
  row({ id: "card-refund", accountId: "acc-2", localDate: "2026-11-06", amountCents: 3_000, categoryId: "11000000" }),
  row({ id: "boleto", accountId: "acc-1", localDate: "2026-11-10", amountCents: -30_000, categoryId: "05000000" }),
  row({ id: "boleto-in", accountId: "acc-2", localDate: "2026-11-10", amountCents: 30_000, categoryId: "05100000" }),
  row({ id: "auto-debit", accountId: "acc-3", localDate: "2026-11-12", amountCents: -45_000, categoryId: "05100000" }),
  row({ id: "auto-in", accountId: "acc-4", localDate: "2026-11-11", amountCents: 45_000, categoryId: "05060000" }),
  row({ id: "cross", accountId: "acc-5", localDate: "2026-11-14", amountCents: -12_000, categoryId: "05000000" }),
  row({ id: "cross-in", accountId: "acc-2", localDate: "2026-11-15", amountCents: 12_000, categoryId: "08000000" }),
  row({ id: "elsewhere", accountId: "acc-1", localDate: "2026-11-18", amountCents: -20_000, categoryId: "05100000" }),
  row({ id: "elsewhere-2", accountId: "acc-3", localDate: "2026-11-19", amountCents: -8_000, categoryId: "05000000" }),
  row({ id: "groceries", accountId: "acc-1", localDate: "2026-11-20", amountCents: -10_000, categoryId: "11000000" }),
  row({ id: "salary", accountId: "acc-1", localDate: "2026-11-05", amountCents: 500_000, categoryId: "01000000" }),
];

const OCTOBER: readonly Transaction[] = [
  row({ id: "groceries-oct", accountId: "acc-1", localDate: "2026-10-20", amountCents: -5_000, categoryId: "11000000" }),
];

function byAccount(rows: readonly Transaction[]): Record<string, Transaction[]> {
  const grouped: Record<string, Transaction[]> = {};
  for (const transaction of rows) {
    grouped[transaction.accountId] = [...(grouped[transaction.accountId] ?? []), transaction];
  }
  return grouped;
}

/** Every November card row lands on the bill closing on 8 December, which is November's. */
const BILLS = Object.fromEntries([...CARDS].map((card) => [card, [bill({ id: `${card}-nov`, closingDate: "2026-12-08", dueDate: "2026-12-15" })]]));

type Group = { readonly spent: string; readonly received: string; readonly count: number; readonly [field: string]: unknown };
type Summary = { readonly spent: string; readonly received: string; readonly groups: readonly Group[] };

async function connect(
  rows: readonly Transaction[] = [...NOVEMBER, ...OCTOBER],
  bills: Readonly<Record<string, readonly Bill[]>> = BILLS,
): Promise<{ readonly call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>; readonly close: () => Promise<void> }> {
  const source = fakeSource({ transactions: byAccount(rows), bills });
  const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const result = await client.callTool({ name, arguments: args });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);
    assert.notEqual(result.isError, true, content.text);
    return JSON.parse(content.text) as Record<string, unknown>;
  };
  return { call, close: async () => { await client.close(); await server.close(); } };
}

const cents = (decimal: string): number => Math.round(Number(decimal) * 100);
const NOVEMBER_RANGE = { startDate: "2026-11-01", endDate: "2026-11-30" };
const OCTOBER_RANGE = { startDate: "2026-10-01", endDate: "2026-10-31" };

describe("card bill payments, end to end", () => {
  it("counts only real spending and income in a month with same-bank, automatic, cross-bank and unconnected-card payments, under every groupBy and both cardsBy", async () => {
    const { call, close } = await connect();
    try {
      for (const cardsBy of ["bill", "date"]) {
        for (const groupBy of Object.values(GROUP_BY)) {
          const summary = await call("summarizeTransactions", { ...NOVEMBER_RANGE, groupBy, cardsBy }) as unknown as Summary;
          const label = `${cardsBy}/${groupBy}`;
          assert.equal(summary.spent, "680.00", label);
          assert.equal(summary.received, "5030.00", label);
          assert.equal(summary.groups.reduce((sum, group) => sum + cents(group.spent), 0), cents(summary.spent), label);
          assert.equal(summary.groups.reduce((sum, group) => sum + cents(group.received), 0), cents(summary.received), label);
          assert.equal(summary.groups.reduce((sum, group) => sum + group.count, 0), NOVEMBER.length, label);
        }
      }
    } finally {
      await close();
    }
  });

  it("keeps a paired row in its account and category group with nothing spent or received", async () => {
    const { call, close } = await connect();
    try {
      for (const cardsBy of ["bill", "date"]) {
        const byAccountSummary = await call("summarizeTransactions", { ...NOVEMBER_RANGE, groupBy: "account", cardsBy }) as unknown as Summary;
        const accountGroup = (id: string): Group | undefined => byAccountSummary.groups.find((group) => group["accountId"] === id);
        assert.equal(accountGroup("acc-1")?.spent, "300.00", cardsBy);
        assert.equal(accountGroup("acc-5")?.spent, "0.00", cardsBy);
        assert.equal(accountGroup("acc-5")?.count, 1, cardsBy);
        assert.equal(accountGroup("acc-4")?.received, "0.00", cardsBy);

        const byCategory = await call("summarizeTransactions", { ...NOVEMBER_RANGE, groupBy: "category", cardsBy }) as unknown as Summary;
        const transfers = byCategory.groups.find((group) => group["category"] === "05000000");
        assert.equal(transfers?.spent, "280.00", cardsBy);
        assert.equal(transfers?.received, "0.00", cardsBy);
      }
    } finally {
      await close();
    }
  });

  it("compareSpending equals two summaries in both cardsBy modes", async () => {
    const { call, close } = await connect();
    try {
      for (const cardsBy of ["bill", "date"]) {
        const compared = await call("compareSpending", { periodA: OCTOBER_RANGE, periodB: NOVEMBER_RANGE, cardsBy }) as { periodA: { spent: string }; periodB: { spent: string }; change: string };
        const october = await call("summarizeTransactions", { ...OCTOBER_RANGE, cardsBy }) as unknown as Summary;
        const november = await call("summarizeTransactions", { ...NOVEMBER_RANGE, cardsBy }) as unknown as Summary;
        assert.equal(compared.periodA.spent, october.spent, cardsBy);
        assert.equal(compared.periodB.spent, november.spent, cardsBy);
        assert.equal(compared.periodB.spent, "680.00", cardsBy);
        assert.equal(cents(compared.change), cents(november.spent) - cents(october.spent), cardsBy);
      }
    } finally {
      await close();
    }
  });
});

describe("a card bill paid from an account that isn't connected, end to end (#55)", () => {
  /** Card credits on `acc-6` with no checking debit of their amount anywhere: two the bill lists as payments, and a refund it doesn't. */
  const UNCONNECTED = [
    row({ id: "slip-in", accountId: "acc-6", localDate: "2026-11-22", amountCents: 25_000, categoryId: "05000000" }),
    row({ id: "listed-other", accountId: "acc-6", localDate: "2026-11-23", amountCents: 9_000, categoryId: "12020000" }),
    row({ id: "card-estorno", accountId: "acc-6", localDate: "2026-11-24", amountCents: 4_000, categoryId: "08090000" }),
  ];
  const LISTING_BILLS = {
    ...BILLS,
    "acc-6": [bill({
      id: "acc-6-nov",
      closingDate: "2026-12-08",
      dueDate: "2026-12-15",
      paymentsCents: 34_000,
      paymentCount: 2,
      payments: [
        { id: "pay-slip", amountCents: 25_000, date: "2026-11-22", mode: "BANK_SLIP" },
        { id: "pay-other", amountCents: 9_000, date: "2026-11-23", mode: "BANK_SLIP" },
      ],
    })],
  };
  const ROWS = [...NOVEMBER, ...UNCONNECTED, ...OCTOBER];

  it("counts a listed credit as neither spending nor income, whatever its category, and keeps the unlisted refund as income, under every groupBy and both cardsBy", async () => {
    const { call, close } = await connect(ROWS, LISTING_BILLS);
    try {
      for (const cardsBy of ["bill", "date"]) {
        for (const groupBy of Object.values(GROUP_BY)) {
          const summary = await call("summarizeTransactions", { ...NOVEMBER_RANGE, groupBy, cardsBy }) as unknown as Summary;
          const label = `${cardsBy}/${groupBy}`;
          assert.equal(summary.spent, "680.00", label);
          assert.equal(summary.received, "5070.00", label);
          assert.equal(summary.groups.reduce((sum, group) => sum + cents(group.spent), 0), cents(summary.spent), label);
          assert.equal(summary.groups.reduce((sum, group) => sum + cents(group.received), 0), cents(summary.received), label);
          assert.equal(summary.groups.reduce((sum, group) => sum + group.count, 0), NOVEMBER.length + UNCONNECTED.length, label);
        }
      }
    } finally {
      await close();
    }
  });

  it("keeps the card's three credits in its account group with only the refund received", async () => {
    const { call, close } = await connect(ROWS, LISTING_BILLS);
    try {
      for (const cardsBy of ["bill", "date"]) {
        const summary = await call("summarizeTransactions", { ...NOVEMBER_RANGE, groupBy: "account", cardsBy }) as unknown as Summary;
        const card = summary.groups.find((group) => group["accountId"] === "acc-6");
        assert.equal(card?.received, "40.00", cardsBy);
        assert.equal(card?.count, UNCONNECTED.length, cardsBy);
      }
    } finally {
      await close();
    }
  });

  it("compareSpending still equals two summaries in both cardsBy modes", async () => {
    const { call, close } = await connect(ROWS, LISTING_BILLS);
    try {
      for (const cardsBy of ["bill", "date"]) {
        const compared = await call("compareSpending", { periodA: OCTOBER_RANGE, periodB: NOVEMBER_RANGE, cardsBy }) as { periodA: { spent: string }; periodB: { spent: string }; change: string };
        const october = await call("summarizeTransactions", { ...OCTOBER_RANGE, cardsBy }) as unknown as Summary;
        const november = await call("summarizeTransactions", { ...NOVEMBER_RANGE, cardsBy }) as unknown as Summary;
        assert.equal(compared.periodB.spent, november.spent, cardsBy);
        assert.equal(cents(compared.change), cents(november.spent) - cents(october.spent), cardsBy);
      }
    } finally {
      await close();
    }
  });
});
