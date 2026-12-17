import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Transaction } from "../../../src/core/transaction.ts";
import { COMPARE_SPENDING_DESCRIPTION } from "../../../src/mcp/tools/compare-spending.ts";
import { handlePreviewSpendingGroup } from "../../../src/mcp/tools/preview-spending-group.ts";
import { handleSummarizeTransactions, SUMMARIZE_TRANSACTIONS_DESCRIPTION } from "../../../src/mcp/tools/transactions.ts";
import { cardSpendingDeps, type CardSpendingDeps } from "../../fakes/card-spending.ts";
import { tx } from "../../fakes/transaction-builder.ts";

const NOVEMBER = { startDate: "2026-11-01", endDate: "2026-11-30" };
const DECEMBER = { startDate: "2026-12-01", endDate: "2026-12-31" };
const PAID_DOC = "77777777000177";
const OTHER_DOC = "88888888000188";

type Look = { readonly categoryId?: string; readonly description?: string; readonly document?: string };

function checking(id: string, localDate: string, amountCents: number, look: Look = {}): Transaction {
  const description = look.description ?? "PAGAMENTO FATURA";
  return tx({
    id, accountId: "acc-1", localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, categoryId: look.categoryId ?? "05000000",
    description, descriptionNorm: description, document: look.document ?? null,
  });
}

/** A card credit filed as an internal transfer, so only the match can leave it out. */
function onCard(id: string, localDate: string, amountCents: number, billId: string | null = null): Transaction {
  return tx({
    id, accountId: "card-1", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate, occurredAt: `${localDate}T15:00:00.000Z`,
    amountCents, categoryId: "05060000", description: "PAGAMENTO RECEBIDO", descriptionNorm: "PAGAMENTO RECEBIDO", billId,
  });
}

/** A paired payment of 250.00 and an unpaired transfer of 90.00 that every filter below also reaches. */
const ROWS: readonly Transaction[] = [
  checking("paid", "2026-11-10", -25_000, { document: PAID_DOC }),
  onCard("paid-in", "2026-11-10", 25_000, "nov"),
  checking("unpaired", "2026-11-12", -9_000, { description: "PAGAMENTO FATURA OUTRO BANCO", document: OTHER_DOC }),
];

async function payload(result: Promise<CallToolResult>): Promise<Record<string, unknown>> {
  const settled = await result;
  const first = settled.content[0];
  assert.ok(first !== undefined && first.type === "text");
  assert.notEqual(settled.isError, true, first.text);
  return JSON.parse(first.text) as Record<string, unknown>;
}

async function spentOf(deps: CardSpendingDeps, input: Record<string, unknown>): Promise<string> {
  return (await payload(handleSummarizeTransactions(deps, input)))["spent"] as string;
}

describe("the request's filters never hide a bill payment's partner", () => {
  const FILTERS: readonly { readonly name: string; readonly filter: Record<string, unknown> }[] = [
    { name: "accountType", filter: { accountType: "BANK" } },
    { name: "accountSubtype", filter: { accountSubtype: "CHECKING_ACCOUNT" } },
    { name: "categories", filter: { categories: ["05000000"] } },
    { name: "search", filter: { search: "fatura" } },
    { name: "amounts", filter: { minAmountCents: -30_000, maxAmountCents: -5_000 } },
    { name: "match", filter: { match: { any: [{ accountType: "BANK", text: "fatura" }] } } },
  ];
  for (const { name, filter } of FILTERS) {
    it(`leaves the paired debit out and counts the unpaired one, filtered by ${name}`, async () => {
      assert.equal(await spentOf(cardSpendingDeps(ROWS), { ...NOVEMBER, ...filter }), "90.00");
    });
  }
});

describe("where a bill payment pairs and where it does not", () => {
  for (const cardsBy of ["bill", "date"] as const) {
    it(`pairs across the month edge, each side leaving its own month, with cardsBy: "${cardsBy}"`, async () => {
      const deps = cardSpendingDeps([checking("edge", "2026-11-30", -12_000), onCard("edge-in", "2026-12-01", 12_000)]);
      const november = await payload(handleSummarizeTransactions(deps, { ...NOVEMBER, cardsBy: "date" }));
      const december = await payload(handleSummarizeTransactions(deps, { ...DECEMBER, cardsBy }));

      assert.equal(november["spent"], "0.00");
      assert.equal(december["received"], "0.00");
    });
  }

  it("counts both sides when they are four days apart", async () => {
    const result = await payload(handleSummarizeTransactions(cardSpendingDeps([checking("d", "2026-11-10", -12_000), onCard("c", "2026-11-14", 12_000)]), { ...NOVEMBER, cardsBy: "date" }));

    assert.deepEqual([result["spent"], result["received"]], ["120.00", "120.00"]);
  });

  it("counts both sides when they are one cent apart", async () => {
    const result = await payload(handleSummarizeTransactions(cardSpendingDeps([checking("d", "2026-11-10", -12_000), onCard("c", "2026-11-10", 12_001)]), { ...NOVEMBER, cardsBy: "date" }));

    assert.deepEqual([result["spent"], result["received"]], ["120.00", "120.01"]);
  });

  it("never pairs a debit dated after today, so its would-be partner counts", async () => {
    const deps = cardSpendingDeps([checking("later", "2026-12-21", -12_000), onCard("now", "2026-12-20", 12_000)]);
    const result = await payload(handleSummarizeTransactions(deps, { ...DECEMBER, cardsBy: "date" }));

    assert.equal(result["received"], "120.00");
    assert.deepEqual(result["upcoming"], { total: "-120.00", count: 1 });
  });
});

describe("the subcategory lower bound and the match preview agree with the totals", () => {
  it("leaves the paired debit out of withoutSubcategory's spending", async () => {
    const result = await payload(handleSummarizeTransactions(cardSpendingDeps(ROWS), { ...NOVEMBER, groupBy: "subcategory", categories: ["05100000"] }));
    const transfers = (result["withoutSubcategory"] as readonly Record<string, unknown>[]).find((gap) => gap["category"] === "05000000");

    assert.equal(transfers?.["spent"], "90.00");
    assert.equal(transfers?.["count"], 2);
  });

  it("leaves the paired debit out of the month, the rule hits and its counterparty, while the rule still counts it", async () => {
    const match = { any: [{ accountType: "BANK", text: "fatura" }] };
    const result = await payload(handlePreviewSpendingGroup(cardSpendingDeps(ROWS), { match }));
    const months = result["months"] as readonly Record<string, unknown>[];
    const rules = result["rules"] as readonly Record<string, unknown>[];
    const counterparties = result["topCounterparties"] as readonly Record<string, unknown>[];

    assert.equal(months.find((month) => month["month"] === "2026-11")?.["spent"], "90.00");
    assert.deepEqual(rules[0], { rule: 0, count: 2, spent: "90.00" });
    assert.equal(counterparties.find((entry) => entry["key"] === PAID_DOC)?.["spent"], "0.00");
    assert.equal(counterparties.find((entry) => entry["key"] === OTHER_DOC)?.["spent"], "90.00");
  });
});

describe("the tool descriptions say how a bill payment is recognised", () => {
  for (const [name, description] of [["summarizeTransactions", SUMMARIZE_TRANSACTIONS_DESCRIPTION], ["compareSpending", COMPARE_SPENDING_DESCRIPTION]] as const) {
    it(`${name} names the connected card and the payment to a card that isn't connected`, () => {
      assert.match(description, /connected card/u);
      assert.match(description, /isn't connected/u);
      assert.doesNotMatch(description, new RegExp(["get", "Transactions"].join(""), "u"));
    });
  }
});
