import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { handleCompareSpending } from "../../../src/mcp/tools/compare-spending.ts";
import { handleListTransactions, handleSummarizeTransactions } from "../../../src/mcp/tools/transactions.ts";
import { handleSaveSpendingGroup } from "../../../src/mcp/tools/spending-groups.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { BILL_CYCLE_ROWS, cardSpendingDeps, type CardSpendingDeps } from "../../fakes/card-spending.ts";

const FOOD = { any: [{ category: "11000000" }] };
const CARD_ONLY = { any: [{ accountId: "card-1" }] };
const DECEMBER = { startDate: "2026-12-01", endDate: "2026-12-31" };
const NOVEMBER = { startDate: "2026-11-01", endDate: "2026-11-30" };

function textOf(result: CallToolResult): string {
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  return first.text;
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  assert.notEqual(result.isError, true, textOf(result));
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

/** `BILL_CYCLE_ROWS` seen on 2026-12-20, with "Comida" (every food row) and "Cartão" (card-1's rows) saved. */
async function depsWithGroups(): Promise<CardSpendingDeps> {
  const deps = cardSpendingDeps(BILL_CYCLE_ROWS);
  for (const [name, match] of [["Comida", FOOD], ["Cartão", CARD_ONLY]] as const) {
    payloadOf(await handleSaveSpendingGroup(deps, { name, purpose: "Tracking", match, force: true }));
  }
  return deps;
}

function insertRaw(deps: CardSpendingDeps, id: string, name: string, matchJson: string): void {
  deps.source.db.prepare(`INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
    VALUES (?, ?, ?, 'p', ?, NULL, 'then', 'then')`).run(id, name, name.toLowerCase(), matchJson);
}

async function spent(deps: ToolDeps, input: Record<string, unknown>): Promise<string> {
  return String(payloadOf(await handleSummarizeTransactions(deps, input))["spent"]);
}

describe("the group filter", () => {
  it("counts a group's card purchases by purchase date unless cardsBy says otherwise", async () => {
    const deps = await depsWithGroups();
    const byGroup = await spent(deps, { ...DECEMBER, group: "comida" });
    assert.equal(byGroup, await spent(deps, { ...DECEMBER, match: FOOD, cardsBy: "date" }));
    assert.equal(byGroup, "70.00");

    const byBill = await spent(deps, { ...DECEMBER, group: "Comida", cardsBy: "bill" });
    assert.equal(byBill, await spent(deps, { ...DECEMBER, match: FOOD }));
    assert.equal(byBill, "20.00");
  });

  it("refuses group together with match", async () => {
    const deps = await depsWithGroups();
    const refused = await handleSummarizeTransactions(deps, { ...DECEMBER, group: "Comida", match: FOOD });
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), /Pass either `group` or `match`, not both/u);
  });

  it("refuses an unknown group, listing the saved names", async () => {
    const deps = await depsWithGroups();
    const refused = await handleSummarizeTransactions(deps, { ...DECEMBER, group: "Delivery" });
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), /No spending group named "Delivery"\. Saved groups: Cartão, Comida\./u);

    const empty = cardSpendingDeps(BILL_CYCLE_ROWS);
    const none = await handleListTransactions(empty, { ...DECEMBER, group: "Delivery", limit: 10 });
    assert.match(textOf(none), /No spending group named "Delivery"; none are saved\./u);
  });

  it("refuses a group whose saved match today's rules refuse, or that names an account no longer connected", async () => {
    const deps = await depsWithGroups();
    insertRaw(deps, "grp_regex", "Broken", '{"any":[{"regex":"(a+)+"}]}');
    insertRaw(deps, "grp_gone", "Gone", '{"any":[{"accountId":"acc-gone"}]}');
    const broken = await handleSummarizeTransactions(deps, { ...DECEMBER, group: "Broken" });
    assert.equal(broken.isError, true);
    assert.match(textOf(broken), /Spending group "Broken" cannot be used: match\.any\.0\.regex .*Fix it with updateSpendingGroup\./u);
    const gone = await handleCompareSpending(deps, { periodA: NOVEMBER, periodB: DECEMBER, group: "Gone" });
    assert.equal(gone.isError, true);
    assert.match(textOf(gone), /match\.any\.0\.accountId is not one of the connected accounts/u);
  });

  it("compares a group the way two summaries by purchase date do", async () => {
    const deps = await depsWithGroups();
    const compared = payloadOf(await handleCompareSpending(deps, { periodA: NOVEMBER, periodB: DECEMBER, group: "Comida" })) as Record<string, Record<string, unknown>>;
    assert.equal(compared["periodA"]?.["spent"], await spent(deps, { ...NOVEMBER, match: FOOD, cardsBy: "date" }));
    assert.equal(compared["periodB"]?.["spent"], await spent(deps, { ...DECEMBER, match: FOOD, cardsBy: "date" }));
    assert.equal(compared["periodA"]?.["spent"], "130.00");
  });

  it("lists exactly the rows a group's match catches, with a cursor that belongs to that group", async () => {
    const deps = await depsWithGroups();
    const all = { startDate: "2026-11-01", endDate: "2026-12-31" };
    const listed = payloadOf(await handleListTransactions(deps, { ...all, group: "Cartão", limit: 100 })) as { readonly transactions: readonly Record<string, unknown>[] };
    const direct = payloadOf(await handleListTransactions(deps, { ...all, match: CARD_ONLY, limit: 100 })) as { readonly transactions: readonly Record<string, unknown>[] };
    assert.deepEqual(listed.transactions, direct.transactions);
    assert.deepEqual(listed.transactions.map((row) => row["id"]).sort(), ["c-dec03", "c-nov05", "c-nov20"]);

    const page = payloadOf(await handleListTransactions(deps, { ...all, group: "Cartão", limit: 1 }));
    const cursor = String(page["cursor"]);
    const next = payloadOf(await handleListTransactions(deps, { ...all, group: "Cartão", limit: 1, cursor }));
    assert.equal((next["transactions"] as readonly Record<string, unknown>[]).length, 1);
    const elsewhere = await handleListTransactions(deps, { ...all, group: "Comida", limit: 1, cursor });
    assert.equal(elsewhere.isError, true);
    assert.match(textOf(elsewhere), /Invalid transaction cursor/u);
  });
});
