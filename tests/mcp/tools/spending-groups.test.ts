import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Transaction } from "../../../src/core/transaction.ts";
import {
  handleDeleteSpendingGroup,
  handleListSpendingGroups,
  handleSaveSpendingGroup,
  handleUpdateSpendingGroup,
} from "../../../src/mcp/tools/spending-groups.ts";
import { handleSummarizeTransactions } from "../../../src/mcp/tools/transactions.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { cardSpendingDeps, spend, type CardSpendingDeps } from "../../fakes/card-spending.ts";

type Look = { readonly categoryId: string; readonly descriptionNorm: string };

function onCard(id: string, localDate: string, amountCents: number, look: Look): Transaction {
  return { ...spend(id, localDate, amountCents, { card: "card-1", billId: null }), ...look, description: look.descriptionNorm };
}

const IFOOD = { categoryId: "11020000", descriptionNorm: "IFOOD *RESTAURANTE" };
const RAPPI = { categoryId: "11020000", descriptionNorm: "RAPPI" };
const MERCADO = { categoryId: "11010000", descriptionNorm: "IFOOD MERCADO" };

/** Seen on 2026-12-15: three iFood delivery orders, one iFood Mercado purchase, one Rappi order and a May row outside the window. */
const ROWS: readonly Transaction[] = [
  onCard("if-aug", "2026-08-10", -4_500, IFOOD),
  onCard("if-oct", "2026-10-03", -3_000, IFOOD),
  onCard("if-dec", "2026-12-02", -2_000, IFOOD),
  onCard("mercado", "2026-11-04", -8_000, MERCADO),
  onCard("rappi", "2026-09-09", -2_500, RAPPI),
  onCard("old", "2026-05-20", -9_900, IFOOD),
];

const DELIVERY = { any: [{ category: "11020000" }] };
const IFOOD_MATCH = { any: [{ regex: "ifood" }] };

type Deps = CardSpendingDeps & { readonly spendingGroups: NonNullable<ToolDeps["spendingGroups"]> };

function depsOf(rows: readonly Transaction[] = ROWS): Deps {
  const deps = cardSpendingDeps(rows, "2026-12-15");
  const spendingGroups = deps.source.spendingGroups;
  assert.ok(spendingGroups !== undefined);
  return { ...deps, spendingGroups };
}

function textOf(result: CallToolResult): string {
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  return first.text;
}

function payloadOf(result: CallToolResult): Record<string, unknown> {
  assert.notEqual(result.isError, true, textOf(result));
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

type Group = Record<string, unknown> & { readonly id: string; readonly name: string };

async function save(deps: ToolDeps, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  return payloadOf(await handleSaveSpendingGroup(deps, { purpose: "Tracking", ...input }));
}

async function listed(deps: ToolDeps): Promise<readonly Group[]> {
  return (payloadOf(await handleListSpendingGroups(deps)) as { readonly groups: readonly Group[] }).groups;
}

async function summarySpent(deps: ToolDeps, month: string, match: unknown): Promise<string> {
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const summary = payloadOf(await handleSummarizeTransactions(deps, { startDate: `${month}-01`, endDate: `${month}-${String(lastDay)}`, match, cardsBy: "date" }));
  return String(summary["spent"]);
}

describe("saveSpendingGroup", () => {
  it("saves a group with its normalized match and limit, and lists it", async () => {
    const deps = depsOf();
    const saved = await save(deps, { name: "Delivery", purpose: "Food brought home", match: { any: [{ text: "ifood ltda", category: "11020000" }], exclude: [] }, monthlyLimitCents: 30_000 });
    assert.equal(saved["created"], true);
    const group = saved["group"] as Group;
    assert.match(group.id, /^grp_[0-9a-f]{12}$/u);
    const [only, ...rest] = await listed(deps);
    assert.deepEqual(rest, []);
    assert.deepEqual(only, group);
    const { createdAt, updatedAt, ...fields } = group;
    assert.deepEqual(fields, {
      id: group.id,
      name: "Delivery",
      purpose: "Food brought home",
      match: { any: [{ category: "11020000", text: "IFOOD" }] },
      monthlyLimit: "300.00",
    });
    assert.equal(createdAt, updatedAt);
  });

  it("refuses a name another group already folds to, naming that group", async () => {
    const deps = depsOf();
    const first = (await save(deps, { name: "Delivery", match: DELIVERY }))["group"] as Group;
    const refused = await handleSaveSpendingGroup(deps, { name: "délivery ", purpose: "Again", match: IFOOD_MATCH });
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), new RegExp(`"Delivery" \\(${first.id}\\)`, "u"));
    assert.equal((await listed(deps)).length, 1);
  });

  it("returns the group a new match mostly repeats and creates nothing without force", async () => {
    const deps = depsOf();
    const delivery = (await save(deps, { name: "Delivery", match: DELIVERY }))["group"] as Group;
    const overlap = await save(deps, { name: "iFood", match: IFOOD_MATCH });
    assert.deepEqual(overlap, {
      created: false,
      overlapsWith: { id: delivery.id, name: "Delivery", sharedRows: 3, newRows: 4, sharedSpent: "95.00" },
    });
    assert.equal((await listed(deps)).length, 1);

    const forced = await save(deps, { name: "iFood", match: IFOOD_MATCH, force: true });
    assert.equal(forced["created"], true);
    assert.deepEqual((await listed(deps)).map(({ name }) => name), ["Delivery", "iFood"]);
  });

  it("creates a group sharing exactly half of its rows without force", async () => {
    const deps = depsOf();
    await save(deps, { name: "Delivery", match: DELIVERY });
    const saved = await save(deps, { name: "Mixed", match: { any: [{ text: "mercado" }, { text: "rappi" }] } });
    assert.equal(saved["created"], true);
  });

  it("refuses a match naming an account that is not connected", async () => {
    const refused = await handleSaveSpendingGroup(depsOf(), { name: "Ghost", purpose: "p", match: { any: [{ accountId: "acc-gone" }] } });
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), /match\.any\.0\.accountId is not one of the connected accounts/u);
  });

  it("refuses an invalid limit and an empty name", async () => {
    for (const input of [{ name: "X", monthlyLimitCents: 0 }, { name: "" }, { name: "X", monthlyLimitCents: 10.5 }]) {
      const refused = await handleSaveSpendingGroup(depsOf(), { purpose: "p", match: DELIVERY, ...input });
      assert.equal(refused.isError, true, JSON.stringify(input));
    }
  });
});

describe("updateSpendingGroup", () => {
  it("returns every preview month before and after a new match, each equal to a summary by purchase date", async () => {
    const deps = depsOf();
    const group = (await save(deps, { name: "Delivery", match: DELIVERY }))["group"] as Group;
    const updated = await handleUpdateSpendingGroup(deps, { id: group.id, match: IFOOD_MATCH });
    const payload = payloadOf(updated) as { readonly group: Group; readonly matchChange: { readonly months: readonly Record<string, unknown>[] } };
    assert.deepEqual(payload.group["match"], IFOOD_MATCH);
    const months = payload.matchChange.months;
    assert.deepEqual(months.map((entry) => entry["month"]), ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    assert.deepEqual(months.map((entry) => entry["partial"]), [undefined, undefined, undefined, undefined, undefined, undefined, true]);
    for (const entry of months) {
      const month = String(entry["month"]);
      assert.equal(entry["before"], await summarySpent(deps, month, DELIVERY), month);
      assert.equal(entry["after"], await summarySpent(deps, month, IFOOD_MATCH), month);
    }
    assert.deepEqual(months.find((entry) => entry["month"] === "2026-11"), { month: "2026-11", before: "0.00", after: "80.00" });
  });

  it("renames, changes the purpose and removes the limit without a matchChange", async () => {
    const deps = depsOf();
    const group = (await save(deps, { name: "Delivery", match: DELIVERY, monthlyLimitCents: 30_000 }))["group"] as Group;
    const updated = payloadOf(await handleUpdateSpendingGroup(deps, { id: group.id, name: "Entrega", purpose: "Changed", monthlyLimitCents: null }));
    assert.ok(!("matchChange" in updated));
    const after = updated["group"] as Group;
    assert.equal(after.id, group.id);
    assert.equal(after.name, "Entrega");
    assert.equal(after["purpose"], "Changed");
    assert.ok(!("monthlyLimit" in after));
    assert.deepEqual(await listed(deps), [after]);
  });

  it("sets a new limit and has no matchChange when the match is the same", async () => {
    const deps = depsOf();
    const group = (await save(deps, { name: "Delivery", match: DELIVERY }))["group"] as Group;
    const updated = payloadOf(await handleUpdateSpendingGroup(deps, { id: group.id, match: { any: [{ category: "11020000" }], exclude: [] }, monthlyLimitCents: 12_345 }));
    assert.ok(!("matchChange" in updated));
    assert.equal((updated["group"] as Group)["monthlyLimit"], "123.45");
  });

  it("refuses an unknown id and a rename onto another group's name", async () => {
    const deps = depsOf();
    await save(deps, { name: "Delivery", match: DELIVERY });
    const other = (await save(deps, { name: "Car", match: { any: [{ text: "posto" }] } }))["group"] as Group;
    const unknown = await handleUpdateSpendingGroup(deps, { id: "grp_missing", purpose: "x" });
    assert.equal(unknown.isError, true);
    assert.match(textOf(unknown), /No spending group with id grp_missing/u);
    const collision = await handleUpdateSpendingGroup(deps, { id: other.id, name: "DELIVERY" });
    assert.equal(collision.isError, true);
    assert.match(textOf(collision), /"Delivery"/u);
  });

  it("reports why the previous match no longer works and gives only the after side", async () => {
    const deps = depsOf();
    deps.source.db.prepare(`INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
      VALUES ('grp_broken', 'Broken', 'broken', 'p', '{"any":[{"regex":"(a+)+"}]}', NULL, 'then', 'then')`).run();
    const updated = payloadOf(await handleUpdateSpendingGroup(deps, { id: "grp_broken", match: DELIVERY })) as {
      readonly previousProblem: string;
      readonly matchChange: { readonly months: readonly Record<string, unknown>[] };
    };
    assert.match(updated.previousProblem, /match\.any\.0\.regex/u);
    assert.ok(updated.matchChange.months.every((entry) => !("before" in entry) && typeof entry["after"] === "string"));
  });
});

describe("deleteSpendingGroup", () => {
  it("deletes a group by id and reports 0 the second time", async () => {
    const deps = depsOf();
    const group = (await save(deps, { name: "Delivery", match: DELIVERY }))["group"] as Group;
    assert.deepEqual(payloadOf(await handleDeleteSpendingGroup(deps, { id: group.id })), { id: group.id, deleted: 1 });
    assert.deepEqual(payloadOf(await handleDeleteSpendingGroup(deps, { id: group.id })), { id: group.id, deleted: 0 });
    assert.deepEqual(await listed(deps), []);
  });
});

describe("listSpendingGroups", () => {
  it("shows a saved group whose regex today's policy refuses with a problem, next to a valid one", async () => {
    const deps = depsOf();
    await save(deps, { name: "Delivery", match: DELIVERY });
    deps.source.db.prepare(`INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
      VALUES ('grp_broken', 'Broken', 'broken', 'p', '{"any":[{"regex":"(a+)+"}]}', 5000, 'then', 'then')`).run();
    const groups = await listed(deps);
    assert.deepEqual(groups.map(({ name }) => name), ["Broken", "Delivery"]);
    assert.match(String(groups[0]?.["problem"]), /^match\.any\.0\.regex /u);
    assert.ok(!("problem" in (groups[1] ?? {})));
  });

  it("shows a saved group naming a card no saved card has with a problem", async () => {
    const deps = depsOf();
    deps.source.db.prepare(`INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
      VALUES ('grp_card', 'Ana', 'ana', 'p', '{"any":[{"card":"cartao da ana"}]}', NULL, 'then', 'then')`).run();
    const groups = await listed(deps);
    assert.equal(groups[0]?.["problem"], "match.any.0.card is not a named card; listCards shows them");
  });

  it("says the storage is unavailable when the source has none", async () => {
    const deps = depsOf();
    const result = await handleListSpendingGroups({ ...deps, spendingGroups: null });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /Spending group storage is unavailable/u);
  });
});
