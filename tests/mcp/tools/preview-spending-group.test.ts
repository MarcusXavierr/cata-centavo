import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Transaction } from "../../../src/core/transaction.ts";
import { handlePreviewSpendingGroup, PREVIEW_SPENDING_GROUP_DESCRIPTION } from "../../../src/mcp/tools/preview-spending-group.ts";
import { handleSummarizeTransactions } from "../../../src/mcp/tools/transactions.ts";
import { cardSpendingDeps, spend, type CardSpendingDeps } from "../../fakes/card-spending.ts";

type Look = { readonly categoryId: string; readonly descriptionNorm: string };

function onCard(id: string, localDate: string, amountCents: number, look: Look & { readonly card?: string; readonly billId?: string }): Transaction {
  return { ...spend(id, localDate, amountCents, { card: look.card ?? "card-1", billId: look.billId ?? null }), categoryId: look.categoryId, descriptionNorm: look.descriptionNorm, description: look.descriptionNorm };
}

const DELIVERY = { categoryId: "11020000", descriptionNorm: "RAPPI" };
const IFOOD = { categoryId: "11020000", descriptionNorm: "IFOOD *RESTAURANTE" };
const MERCADO = { categoryId: "11010000", descriptionNorm: "IFOOD MERCADO" };

/**
 * Delivery from June to December 2026, seen on 2026-12-20: card purchases in
 * most months (July has only groceries, which the match excludes), a purchase
 * of 3 December on November's bill, an iFood PIX, a refund, a card bill
 * payment, a May row outside the window and an instalment dated after today.
 */
const ROWS: readonly Transaction[] = [
  onCard("d-jun", "2026-06-05", -3_000, DELIVERY),
  onCard("m-1", "2026-07-10", -8_000, MERCADO),
  onCard("m-2", "2026-07-11", -2_000, MERCADO),
  onCard("d-aug", "2026-08-10", -4_500, { ...IFOOD, card: "card-2" }),
  onCard("refund", "2026-08-20", 1_000, DELIVERY),
  { ...spend("pix", "2026-09-12", -6_000, "checking"), categoryId: "05000000", descriptionNorm: "PIX ENVIADO IFOOD", document: "55555555000155", counterpartyName: "IFOOD.COM", paymentMethod: "PIX" },
  onCard("m-3", "2026-10-02", -1_500, { ...MERCADO, categoryId: "11020000", card: "card-2" }),
  onCard("d-oct", "2026-10-15", -2_500, { categoryId: "11020000", descriptionNorm: "ZE DELIVERY" }),
  { ...spend("bill-pay", "2026-11-15", -50_000, "checking"), categoryId: "05100000", descriptionNorm: "PAGAMENTO FATURA" },
  { ...spend("bill-pay-in", "2026-11-15", 50_000, { card: "card-1", billId: "nov" }), categoryId: "05100000", descriptionNorm: "PAGAMENTO RECEBIDO" },
  onCard("d-nov", "2026-11-20", -3_500, { ...DELIVERY, billId: "nov" }),
  onCard("d-dec03", "2026-12-03", -5_000, { ...IFOOD, billId: "nov" }),
  onCard("old", "2026-05-20", -9_900, DELIVERY),
  onCard("future", "2026-12-28", -1_200, IFOOD),
];

const MATCH = {
  any: [{ category: "11020000" }, { regex: "ifood|rappi" }],
  exclude: [{ text: "ifood mercado" }],
};

/**
 * Money set aside, which the match below also catches: an investment
 * contribution and a redemption in September, a savings-pot deposit in
 * November. Saved, never spent, so the monthly `spent` must not move.
 */
const SET_ASIDE: readonly Transaction[] = [
  { ...spend("invest-in", "2026-09-03", -20_000, "checking"), categoryId: "03000000", descriptionNorm: "APLICACAO CDB", document: "66666666000166", counterpartyName: "CORRETORA" },
  { ...spend("invest-out", "2026-09-04", 5_000, "checking"), categoryId: "03000000", descriptionNorm: "RESGATE CDB", document: "66666666000166", counterpartyName: "CORRETORA" },
  { ...spend("pot-in", "2026-11-07", -7_000, "checking"), categoryId: "05060000", descriptionNorm: "DINHEIRO RESERVADO META", operationType: "TRANSFERENCIA_SALDO_RESERVADO" },
];

const MATCH_WITH_SAVED = {
  any: [...MATCH.any, { category: "03000000" }, { text: "dinheiro reservado" }],
  exclude: MATCH.exclude,
};

const MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];

function payloadOf(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  assert.notEqual(result.isError, true, first.text);
  assert.doesNotMatch(first.text, /null/u);
  return JSON.parse(first.text) as Record<string, unknown>;
}

type Month = Record<string, unknown> & { readonly month: string; readonly spent: string };

type Block = { readonly count: number; readonly spent: string; readonly rows: readonly Record<string, unknown>[] };

type Preview = Record<string, unknown> & {
  readonly months: readonly Month[];
  readonly rules: readonly Record<string, unknown>[];
  readonly excludes: readonly Record<string, unknown>[];
  readonly topCounterparties: readonly Record<string, unknown>[];
  readonly nearMisses: { readonly excluded: Block; readonly partial: Block };
};

async function preview(deps: CardSpendingDeps, input: Record<string, unknown>): Promise<Preview> {
  return payloadOf(await handlePreviewSpendingGroup(deps, input)) as Preview;
}

async function summaryOf(deps: CardSpendingDeps, month: string, extra: Record<string, unknown>) {
  const match = extra["match"] ?? MATCH;
  const endDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const range = { startDate: `${month}-01`, endDate: `${month}-${String(endDay)}` };
  return payloadOf(await handleSummarizeTransactions(deps, { ...range, groupBy: "month", ...extra, match })) as Record<string, unknown> & {
    readonly spent: string;
    readonly groups: readonly Record<string, unknown>[];
  };
}

async function assertMonthsEqualSummaries(deps: CardSpendingDeps, months: readonly Month[], extra: Record<string, unknown>): Promise<void> {
  for (const month of months) {
    const summary = await summaryOf(deps, month.month, extra);
    const withoutPartial = Object.fromEntries(Object.entries(month).filter(([key]) => key !== "partial"));
    assert.equal(month.spent, summary.spent, month.month);
    if (summary.groups.length === 0) {
      assert.deepEqual(withoutPartial, { month: month.month, label: month.month, spent: "0.00", received: "0.00", total: "0.00", count: 0, sampleIds: [] });
      continue;
    }
    assert.equal(summary.groups.length, 1, month.month);
    assert.deepEqual(withoutPartial, summary.groups[0], month.month);
  }
}

describe("previewSpendingGroup", () => {
  it("covers the six full months before today's and today's, marked partial", async () => {
    const result = await preview(cardSpendingDeps(ROWS), { match: MATCH });
    assert.deepEqual(result.months.map((month) => month.month), MONTHS);
    assert.deepEqual(result.months.map((month) => month["partial"] === true), [false, false, false, false, false, false, true]);
    assert.deepEqual(result["window"], { from: "2026-06-01", to: "2026-12-31" });
    assert.equal(result["cardsBy"], "date");
    assert.equal(result.months.some((month) => (month["sampleIds"] as string[]).includes("old")), false);
  });

  it("totals each month exactly as summarizeTransactions does by purchase date, which is its default", async () => {
    const deps = cardSpendingDeps(ROWS);
    const result = await preview(deps, { match: MATCH });
    await assertMonthsEqualSummaries(deps, result.months, { cardsBy: "date" });
    assert.deepEqual(result.months.map((month) => month.spent), ["30.00", "0.00", "45.00", "60.00", "25.00", "35.00", "50.00"]);
  });

  it("totals each month by bill when asked, as a default summary does, moving the 3 December purchase to November", async () => {
    const deps = cardSpendingDeps(ROWS);
    const result = await preview(deps, { match: MATCH, cardsBy: "bill" });
    assert.equal(result["cardsBy"], "bill");
    await assertMonthsEqualSummaries(deps, result.months, {});
    assert.ok((result.months[5]?.["sampleIds"] as string[]).includes("d-dec03"));
    assert.equal((result.months[6]?.["sampleIds"] as string[]).includes("d-dec03"), false);
  });

  it("carries money set aside into each month exactly as summarizeTransactions does, by date and by bill", async () => {
    const deps = cardSpendingDeps([...ROWS, ...SET_ASIDE]);
    const byDate = await preview(deps, { match: MATCH_WITH_SAVED });
    await assertMonthsEqualSummaries(deps, byDate.months, { cardsBy: "date", match: MATCH_WITH_SAVED });
    const byBill = await preview(deps, { match: MATCH_WITH_SAVED, cardsBy: "bill" });
    await assertMonthsEqualSummaries(deps, byBill.months, { match: MATCH_WITH_SAVED });
    assert.deepEqual(byDate.months.map((month) => month.spent), ["30.00", "0.00", "45.00", "60.00", "25.00", "35.00", "50.00"]);
    assert.deepEqual(byDate.months.map((month) => month["saved"]), [
      undefined,
      undefined,
      undefined,
      { deposited: "200.00", withdrawn: "50.00", net: "150.00" },
      undefined,
      { deposited: "70.00", withdrawn: "0.00", net: "70.00" },
      undefined,
    ]);
  });

  it("counts set-aside rows a rule catches without calling them spending, as the totals do", async () => {
    const result = await preview(cardSpendingDeps([...ROWS, ...SET_ASIDE]), { match: MATCH_WITH_SAVED });
    assert.deepEqual(result.rules.slice(2), [
      { rule: 2, count: 2, spent: "0.00" },
      { rule: 3, count: 1, spent: "0.00" },
    ]);
    assert.deepEqual(result.topCounterparties.find((entry) => entry["key"] === "66666666000166"), {
      key: "66666666000166", kind: "document", name: "CORRETORA", count: 2, spent: "0.00",
    });
  });

  it("lists the excluded iFood Mercado rows as near misses, largest first", async () => {
    const result = await preview(cardSpendingDeps(ROWS), { match: MATCH });
    const excluded = result.nearMisses.excluded;
    assert.equal(excluded.count, 3);
    assert.equal(excluded.spent, "115.00");
    assert.deepEqual(excluded.rows, [
      { id: "m-1", date: "2026-07-10", descriptionNorm: "IFOOD MERCADO", amount: "-80.00", accountId: "card-1", excludedBy: [0] },
      { id: "m-2", date: "2026-07-11", descriptionNorm: "IFOOD MERCADO", amount: "-20.00", accountId: "card-1", excludedBy: [0] },
      { id: "m-3", date: "2026-10-02", descriptionNorm: "IFOOD MERCADO", amount: "-15.00", accountId: "card-2", excludedBy: [0] },
    ]);
    assert.deepEqual(result.excludes, [{ exclude: 0, removed: 3, spent: "115.00" }]);
  });

  it("counts each rule's rows over the window, a row caught by both rules in both", async () => {
    const result = await preview(cardSpendingDeps(ROWS), { match: MATCH });
    assert.deepEqual(result.rules, [
      { rule: 0, count: 7, spent: "185.00" },
      { rule: 1, count: 7, spent: "220.00" },
    ]);
  });

  it("ranks the PIX counterparty by its CNPJ and card merchants by description", async () => {
    const result = await preview(cardSpendingDeps(ROWS), { match: MATCH });
    assert.deepEqual(result.topCounterparties, [
      { key: "IFOOD *RESTAURANTE", kind: "description", count: 3, spent: "95.00" },
      { key: "RAPPI", kind: "description", count: 3, spent: "65.00" },
      { key: "55555555000155", kind: "document", name: "IFOOD.COM", count: 1, spent: "60.00" },
      { key: "ZE DELIVERY", kind: "description", count: 1, spent: "25.00" },
    ]);
  });

  it("lists card iFood rows as partial when only the PIX half of the rule is missing", async () => {
    const result = await preview(cardSpendingDeps(ROWS), { match: { any: [{ regex: "ifood", paymentMethod: "PIX" }] } });
    const partial = result.nearMisses.partial;
    assert.deepEqual(partial.rows.map((row) => row["id"]), ["m-1", "d-dec03", "d-aug", "m-2", "m-3", "future"]);
    for (const row of partial.rows) {
      assert.deepEqual(row["partialOf"], [{ rule: 0, missing: ["paymentMethod"] }]);
    }
    assert.equal(result.months[3]?.spent, "60.00");
  });

  it("produces no partial rows for single-condition rules", async () => {
    const result = await preview(cardSpendingDeps(ROWS), { match: MATCH });
    assert.deepEqual(result.nearMisses.partial, { count: 0, spent: "0.00", rows: [] });
  });

  it("caps the partial rows at 20, largest first, while count covers all 21", async () => {
    const many = Array.from({ length: 21 }, (_unused, index) => onCard(`p-${String(index).padStart(2, "0")}`, "2026-11-05", -(1_000 + index * 10), IFOOD));
    const result = await preview(cardSpendingDeps(many), { match: { any: [{ regex: "ifood", paymentMethod: "PIX" }] } });
    const partial = result.nearMisses.partial;
    assert.equal(partial.count, 21);
    assert.equal(partial.rows.length, 20);
    assert.equal(partial.rows[0]?.["id"], "p-20");
    assert.equal(partial.rows.at(-1)?.["id"], "p-01");
  });

  it("lists another card of the same account as a partial miss naming cardLastFour", async () => {
    const rows = [
      { ...onCard("ana", "2026-11-05", -4_000, IFOOD), cardLastFour: "2222" },
      { ...onCard("own-card", "2026-11-06", -3_000, IFOOD), cardLastFour: "1111" },
    ];
    const result = await preview(cardSpendingDeps(rows), { match: { any: [{ accountId: "card-1", cardLastFour: "2222" }] } });
    assert.equal(result.months[5]?.spent, "40.00");
    assert.deepEqual(result.nearMisses.partial.rows.map((row) => [row["id"], row["partialOf"]]), [["own-card", [{ rule: 0, missing: ["cardLastFour"] }]]]);
  });

  it("says its default counts by purchase date, unlike summarizeTransactions, and never uses the old tool name", () => {
    assert.match(PREVIEW_SPENDING_GROUP_DESCRIPTION, /by purchase date by default \(`cardsBy: "date"`\), unlike `summarizeTransactions`/u);
    assert.match(PREVIEW_SPENDING_GROUP_DESCRIPTION, /`match`/u);
    assert.match(PREVIEW_SPENDING_GROUP_DESCRIPTION, /`exclude`/u);
    assert.doesNotMatch(PREVIEW_SPENDING_GROUP_DESCRIPTION, new RegExp(["get", "Transactions"].join(""), "u"));
  });
});
