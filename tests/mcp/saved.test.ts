import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { Transaction } from "../../src/core/transaction.ts";
import { createServer } from "../../src/mcp/server.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fakeSource } from "../fakes/fake-source.ts";
import { tx } from "../fakes/transaction-builder.ts";

const POT = "TRANSFERENCIA_SALDO_RESERVADO";

type Extra = Partial<Transaction>;

function bank(id: string, localDate: string, description: string, extra: Extra & { readonly amountCents: number }): Transaction {
  return tx({ id, accountId: "acc-1", localDate, occurredAt: `${localDate}T15:00:00.000Z`, description, descriptionNorm: description, ...extra });
}

/**
 * November on one checking account: an investment contribution and a
 * redemption, a PIX to a broker filed under Investimentos, dividends, two pot
 * movements, a pot withdrawal Pluggy already files as an own transfer, a PIX to
 * a friend with the pot's category but not its code, groceries and a salary.
 * October only buys groceries. September has more merchants than the cap, plus
 * a contribution and a pot withdrawal that fold into "Outros".
 */
const ROWS: readonly Transaction[] = [
  bank("invest-in", "2026-11-03", "APLICACAO CDB", { amountCents: -123_400, categoryId: "03000000" }),
  bank("invest-out", "2026-11-04", "RESGATE CDB", { amountCents: 98_765, categoryId: "03000000" }),
  bank("broker-pix", "2026-11-05", "PIX ENVIADO CORRETORA", { amountCents: -40_000, categoryId: "03020000", operationType: "PIX" }),
  bank("dividends", "2026-11-06", "RENDIMENTOS", { amountCents: 1_234, categoryId: "03060000" }),
  bank("pot-in", "2026-11-07", "DINHEIRO RESERVADO META", { amountCents: -30_000, categoryId: "05060000", operationType: POT }),
  bank("pot-out", "2026-11-08", "DINHEIRO RETIRADO META", { amountCents: 10_000, categoryId: "05060000", operationType: POT }),
  bank("pot-out-own", "2026-11-09", "DINHEIRO RETIRADO RESERVA", { amountCents: 4_000, categoryId: "04000000", operationType: POT }),
  bank("pix-friend", "2026-11-10", "PIX ENVIADO AMIGO", { amountCents: -2_500, categoryId: "05060000", operationType: "PIX" }),
  bank("groceries", "2026-11-11", "MERCADO", { amountCents: -20_000, categoryId: "11000000" }),
  bank("salary", "2026-11-12", "SALARIO", { amountCents: 500_000, categoryId: "01000000" }),
  bank("groceries-oct", "2026-10-11", "MERCADO", { amountCents: -15_000, categoryId: "11000000" }),
  ...Array.from({ length: 20 }, (_, index) => bank(`shop-${String(index)}`, "2026-09-10", `LOJA ${String(index).padStart(2, "0")}`, { amountCents: -50_000, categoryId: "11000000" })),
  bank("sep-invest", "2026-09-11", "APLICACAO CDB", { amountCents: -1_000, categoryId: "03000000" }),
  bank("sep-pot", "2026-09-12", "DINHEIRO RETIRADO META", { amountCents: 500, categoryId: "05060000", operationType: POT }),
];

type Saved = { readonly deposited: string; readonly withdrawn: string; readonly net: string };
type Group = Record<string, unknown> & { readonly spent: string; readonly received: string; readonly saved?: Saved };
type Payload = Record<string, unknown> & { readonly spent: string; readonly received: string; readonly saved?: Saved; readonly groups: readonly Group[] };

async function connect() {
  const source = fakeSource({ transactions: { "acc-1": ROWS } });
  const server = createServer({ source, version: "0.0.0", log: fakeLogger() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown>): Promise<Payload> => {
    const result = await client.callTool({ name, arguments: args });
    const content = (result.content as { type: "text"; text: string }[])[0];
    assert.ok(content !== undefined);
    assert.notEqual(result.isError, true, content.text);
    return JSON.parse(content.text) as Payload;
  };
  const close = async () => {
    await client.close();
    await server.close();
  };
  return { call, close };
}

const SEPTEMBER = { startDate: "2026-09-01", endDate: "2026-09-30" };
const OCTOBER = { startDate: "2026-10-01", endDate: "2026-10-31" };
const NOVEMBER = { startDate: "2026-11-01", endDate: "2026-11-30" };
const NOVEMBER_SAVED: Saved = { deposited: "1934.00", withdrawn: "1127.65", net: "806.35" };

function cents(amount: string): number {
  return Math.round(Number(amount) * 100);
}

/** Every group's saved, summed, in cents: what the top level must equal. */
function summedSaved(groups: readonly Group[]): { readonly deposited: number; readonly withdrawn: number } {
  return {
    deposited: groups.reduce((total, group) => total + cents(group.saved?.deposited ?? "0"), 0),
    withdrawn: groups.reduce((total, group) => total + cents(group.saved?.withdrawn ?? "0"), 0),
  };
}

function byCategory(payload: Payload, category: string): Group | undefined {
  return payload.groups.find((group) => group["category"] === category);
}

describe("money set aside, end to end", () => {
  it("keeps spent and received to real spending and income, and reports saved at the top level", async () => {
    const { call, close } = await connect();
    try {
      const november = await call("summarizeTransactions", NOVEMBER);

      assert.equal(november.spent, "225.00");
      assert.equal(november.received, "5012.34");
      assert.deepEqual(november.saved, NOVEMBER_SAVED);
    } finally {
      await close();
    }
  });

  it("carries saved in each category group that set money aside, and the groups add up", async () => {
    const { call, close } = await connect();
    try {
      const november = await call("summarizeTransactions", { ...NOVEMBER, groupBy: "category" });
      const investments = byCategory(november, "03000000");
      const transfers = byCategory(november, "05000000");

      assert.deepEqual([investments?.spent, investments?.received, investments?.saved], ["0.00", "12.34", { deposited: "1634.00", withdrawn: "987.65", net: "646.35" }]);
      assert.deepEqual([transfers?.spent, transfers?.saved], ["25.00", { deposited: "300.00", withdrawn: "100.00", net: "200.00" }]);
      assert.deepEqual(byCategory(november, "04000000")?.saved, { deposited: "0.00", withdrawn: "40.00", net: "-40.00" });
      assert.equal("saved" in (byCategory(november, "11000000") ?? {}), false);
      assert.deepEqual(summedSaved(november.groups), { deposited: 193_400, withdrawn: 112_765 });
    } finally {
      await close();
    }
  });

  it("folds the saved money of merchants past the cap into Outros, and the groups still add up", async () => {
    const { call, close } = await connect();
    try {
      const september = await call("summarizeTransactions", { ...SEPTEMBER, groupBy: "merchant" });
      const others = september.groups.at(-1);

      assert.equal(others?.["others"], true);
      assert.deepEqual(others?.saved, { deposited: "10.00", withdrawn: "5.00", net: "5.00" });
      assert.deepEqual(september.saved, { deposited: "10.00", withdrawn: "5.00", net: "5.00" });
      assert.deepEqual(summedSaved(september.groups), { deposited: 1_000, withdrawn: 500 });
    } finally {
      await close();
    }
  });

  it("omits saved when nothing was set aside", async () => {
    const { call, close } = await connect();
    try {
      const october = await call("summarizeTransactions", OCTOBER);

      assert.equal("saved" in october, false);
      assert.equal(october.groups.some((group) => "saved" in group), false);
    } finally {
      await close();
    }
  });

  it("reports saved per period in compareSpending, and compares spending only", async () => {
    const { call, close } = await connect();
    try {
      const comparison = await call("compareSpending", { periodA: OCTOBER, periodB: NOVEMBER });
      const periodA = comparison["periodA"] as Record<string, unknown>;
      const periodB = comparison["periodB"] as Record<string, unknown>;

      assert.deepEqual(periodB["saved"], NOVEMBER_SAVED);
      assert.equal("saved" in periodA, false);
      assert.equal(comparison["change"], "75.00");
      assert.equal(comparison.groups.some((group) => "saved" in group), false);
      assert.equal(comparison.groups.some((group) => group["category"] === "03000000"), false);
    } finally {
      await close();
    }
  });
});
