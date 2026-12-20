import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Account } from "../../../src/core/account.ts";
import type { Clock, TransactionFilter } from "../../../src/core/contracts.ts";
import type { Transaction } from "../../../src/core/transaction.ts";
import type { TransactionReader } from "../../../src/core/transactions.ts";
import { COMPARE_SPENDING_DESCRIPTION, handleCompareSpending } from "../../../src/mcp/tools/compare-spending.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { handleSummarizeTransactions } from "../../../src/mcp/tools/transactions.ts";
import { account } from "../../fakes/fake-bank.ts";
import { BILL_CYCLE_ROWS, cardSpendingDeps } from "../../fakes/card-spending.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import { fakeSource } from "../../fakes/fake-source.ts";
import { derived, tx } from "../../fakes/transaction-builder.ts";

const OCTOBER = { startDate: "2026-10-01", endDate: "2026-10-31" };
const NOVEMBER = { startDate: "2026-11-01", endDate: "2026-11-30" };

type Deps = ToolDeps & { readonly filters: readonly TransactionFilter[] };

type DepsOptions = {
  readonly rows?: readonly Transaction[];
  readonly accounts?: readonly Account[];
  readonly unavailable?: readonly { readonly connectionId: string; readonly kind: "auth"; readonly message: string }[];
  readonly clock?: Clock;
};

/**
 * A reader over an in-memory list that honours the date range, so each period
 * gets only its own rows, and records every filter it was asked for. The other
 * filters are proven at the request level; the e2e test runs them through SQL.
 */
function depsWith(options: DepsOptions = {}): Deps {
  const accounts = options.accounts ?? [account("acc-1")];
  const filters: TransactionFilter[] = [];
  const rows = options.rows ?? [];
  const reader: TransactionReader = {
    load: async () => ({ accounts, unavailable: options.unavailable ?? [] }),
    query: (filter) => {
      filters.push(filter);
      return rows.filter((row) => row.localDate >= filter.from && row.localDate <= filter.to).map((row) => derived(row));
    },
    byIds: () => [],
    flagMatch: () => [],
    cardRows: () => [],
    dataThrough: () => new Map([["conn-1", "2026-11-30"]]),
    cardsSeen: () => [],
    bills: () => null,
    billPayments: () => [],
  };
  const source = fakeSource({ accounts: { "conn-1": accounts } });
  const clock = options.clock ?? { now: () => new Date("2026-12-14T15:00:00.000Z") };
  return { source, reader, writer: source.writer, clock, log: fakeLogger(), filters };
}

function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  const first = result.content[0];
  assert.ok(first !== undefined);
  assert.equal(first.type, "text");
  assert.ok(first.text !== undefined);
  return first.text;
}

type Payload = {
  readonly groupBy: string;
  readonly change: string;
  readonly changePercent?: string;
  readonly periodA: Record<string, unknown>;
  readonly periodB: Record<string, unknown>;
  readonly groups: readonly Record<string, unknown>[];
};

async function compareOk(deps: ToolDeps, input: Record<string, unknown>): Promise<Payload> {
  const result = await handleCompareSpending(deps, input);
  assert.notEqual(result.isError, true, textOf(result));
  return JSON.parse(textOf(result)) as Payload;
}

function cents(decimal: unknown): number {
  assert.equal(typeof decimal, "string");
  return Math.round(Number(decimal) * 100);
}

function assertSumsClose(payload: Payload): void {
  const sum = (field: string): number => payload.groups.reduce((total, group) => total + cents(group[field]), 0);
  assert.equal(sum("spentA"), cents(payload.periodA.spent));
  assert.equal(sum("spentB"), cents(payload.periodB.spent));
  assert.equal(sum("change"), cents(payload.change));
}

function purchase(id: string, localDate: string, amountCents: number, extra: Partial<Transaction> = {}): Transaction {
  return tx({ id, localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, ...extra });
}

describe("compareSpending passes every shared filter to both periods (AT2)", () => {
  const FILTER_CASES: readonly { readonly name: string; readonly input: Record<string, unknown>; readonly expected: Partial<TransactionFilter> }[] = [
    { name: "categories", input: { categories: ["11000000", "none"] }, expected: { categories: ["11000000", "none"] } },
    { name: "a text search", input: { search: "ifood" }, expected: { search: { kind: "text", term: "IFOOD" } } },
    { name: "a CPF/CNPJ search", input: { search: "12.345.678/0001-90" }, expected: { search: { kind: "document", document: "12345678000190" } } },
    { name: "accountType", input: { accountType: "CREDIT" }, expected: { accountType: "CREDIT" } },
    { name: "accountSubtype", input: { accountSubtype: "CREDIT_CARD" }, expected: { accountSubtype: "CREDIT_CARD" } },
    { name: "minAmountCents", input: { minAmountCents: -5_000 }, expected: { minAmountCents: -5_000 } },
    { name: "maxAmountCents", input: { maxAmountCents: -100 }, expected: { maxAmountCents: -100 } },
  ];

  for (const { name, input, expected } of FILTER_CASES) {
    it(`sends ${name} with each period's own range`, async () => {
      const deps = depsWith();
      await compareOk(deps, { periodA: OCTOBER, periodB: NOVEMBER, ...input });

      assert.equal(deps.filters.length, 2);
      assert.deepEqual(deps.filters.map(({ from, to }) => [from, to]), [["2026-10-01", "2026-10-31"], ["2026-11-01", "2026-11-30"]]);
      for (const filter of deps.filters) {
        assert.deepEqual({ ...filter, from: undefined, to: undefined, accountIds: undefined }, { from: undefined, to: undefined, accountIds: undefined, ...expected });
      }
    });

    it(`asks for exactly what two summarizeTransactions calls ask for: ${name}`, async () => {
      const compared = depsWith();
      const summarized = depsWith();
      await compareOk(compared, { periodA: OCTOBER, periodB: NOVEMBER, ...input });
      await handleSummarizeTransactions(summarized, { ...OCTOBER, ...input });
      await handleSummarizeTransactions(summarized, { ...NOVEMBER, ...input });

      assert.deepEqual(compared.filters, summarized.filters);
    });
  }

  it("groups by category when groupBy is omitted, and says so", async () => {
    const payload = await compareOk(depsWith(), { periodA: OCTOBER, periodB: NOVEMBER });

    assert.equal(payload.groupBy, "category");
  });
});

describe("compareSpending compares spending only (AT3)", () => {
  const clock = { now: () => new Date("2026-11-20T15:00:00.000Z") };
  const both = (prefix: string, localDate: string): readonly Transaction[] => [
    purchase(`${prefix}-salary`, localDate, 1_000_000, { categoryId: "01000000" }),
    purchase(`${prefix}-own`, localDate, -50_000, { categoryId: "04000000" }),
    purchase(`${prefix}-bill-out`, localDate, -20_000, { categoryId: "05100000", accountType: "BANK" }),
    purchase(`${prefix}-bill-in`, localDate, 20_000, { categoryId: "05100000", accountType: "CREDIT" }),
  ];
  const rows = [
    ...both("a", "2026-10-10"),
    purchase("a-food", "2026-10-05", -400, { categoryId: "11000000" }),
    purchase("a-travel", "2026-10-06", -401, { categoryId: "12000000" }),
    purchase("a-shop", "2026-10-07", -3_000, { categoryId: "08000000" }),
    ...both("b", "2026-11-10"),
    purchase("b-food", "2026-11-05", -401, { categoryId: "11000000" }),
    purchase("b-travel", "2026-11-06", -399, { categoryId: "12000000" }),
    purchase("b-instalment", "2026-11-25", -1_500, { categoryId: "10000000" }),
  ];

  it("leaves income, own transfers, bill payments and future instalments out of the groups", async () => {
    const payload = await compareOk(depsWith({ rows, clock }), { periodA: OCTOBER, periodB: NOVEMBER });

    assert.deepEqual(payload.groups, [
      { category: "08000000", label: "Compras", status: "gone", spentA: "30.00", spentB: "0.00", change: "-30.00" },
      { category: "12000000", label: "Viagens", status: "changed", spentA: "4.01", spentB: "3.99", change: "-0.02", changePercent: "-0.5" },
      { category: "11000000", label: "Alimentos e bebidas", status: "changed", spentA: "4.00", spentB: "4.01", change: "0.01", changePercent: "0.3" },
    ]);
    assertSumsClose(payload);
  });

  it("reports the future instalment as upcoming in its own period only", async () => {
    const payload = await compareOk(depsWith({ rows, clock }), { periodA: OCTOBER, periodB: NOVEMBER });

    assert.deepEqual(payload.periodB, { from: "2026-11-01", to: "2026-11-30", days: 30, spent: "8.00", spentPerDay: "0.27", upcoming: { total: "-15.00", count: 1 }, cardsBy: "bill" });
    assert.deepEqual(payload.periodA, { from: "2026-10-01", to: "2026-10-31", days: 31, spent: "38.01", spentPerDay: "1.23", cardsBy: "bill" });
    assert.equal(payload.change, "-30.01");
    assert.equal(payload.changePercent, "-79.0");
  });
});

describe("compareSpending matches before it caps (AT4)", () => {
  /** M01…M23 spend 1.00 in October and 1.00 + n in November; M10B ties M10; SMALL is the smallest in October and the largest in November. */
  function merchantRows(): readonly Transaction[] {
    const grown = (key: string, n: number): readonly Transaction[] => [
      purchase(`${key}-a`, "2026-10-10", -100, { descriptionNorm: key }),
      purchase(`${key}-b`, "2026-11-10", -(100 + n * 100), { descriptionNorm: key }),
    ];
    const numbered = Array.from({ length: 23 }, (_, index) => grown(`M${String(index + 1).padStart(2, "0")}`, index + 1)).flat();
    return [
      ...numbered,
      ...grown("M10B", 10),
      purchase("small-a", "2026-10-11", -10, { descriptionNorm: "SMALL" }),
      purchase("small-b", "2026-11-11", -90_000, { descriptionNorm: "SMALL" }),
    ];
  }

  it("keeps the top twenty by absolute change, ties by key, then one Outros that adds up", async () => {
    const payload = await compareOk(depsWith({ rows: merchantRows() }), { periodA: OCTOBER, periodB: NOVEMBER, groupBy: "merchant" });
    const keys = payload.groups.map((group) => group.merchant);

    assert.equal(payload.groups.length, 21);
    assert.deepEqual(keys.slice(0, 20), ["SMALL", "M23", "M22", "M21", "M20", "M19", "M18", "M17", "M16", "M15", "M14", "M13", "M12", "M11", "M10", "M10B", "M09", "M08", "M07", "M06"]);
    assert.deepEqual(payload.groups.at(-1), { others: true, label: "Outros", groupCount: 5, spentA: "5.00", spentB: "20.00", change: "15.00", changePercent: "300.0" });
    assertSumsClose(payload);
  });

  it("matches a merchant that summarizeTransactions folds into October's Outros, so it is changed, not new", async () => {
    const deps = depsWith({ rows: merchantRows() });
    const payload = await compareOk(deps, { periodA: OCTOBER, periodB: NOVEMBER, groupBy: "merchant" });
    const october = JSON.parse(textOf(await handleSummarizeTransactions(deps, { ...OCTOBER, groupBy: "merchant" }))) as Payload;

    assert.ok(!october.groups.some((group) => group.merchant === "SMALL"));
    assert.deepEqual(payload.groups[0], { merchant: "SMALL", label: "SMALL", status: "changed", spentA: "0.10", spentB: "900.00", change: "899.90", changePercent: "899900.0" });
  });

  it("adds no Outros with exactly twenty merchants", async () => {
    const kept = new Set(["SMALL", ...Array.from({ length: 19 }, (_, index) => `M${String(index + 1).padStart(2, "0")}`)]);
    const twenty = merchantRows().filter((row) => kept.has(row.descriptionNorm));
    const payload = await compareOk(depsWith({ rows: twenty }), { periodA: OCTOBER, periodB: NOVEMBER, groupBy: "merchant" });

    assert.equal(payload.groups.length, 20);
    assert.ok(payload.groups.every((group) => group.others === undefined));
  });

  it("folds counterparties the same way", async () => {
    const rows = Array.from({ length: 25 }, (_, index) => purchase(`doc-${String(index)}`, "2026-11-10", -(index + 1) * 100, {
      document: `${String(10_000_000_000_000 + index)}`, counterpartyName: `PAYEE ${String(index)}`,
    }));
    const payload = await compareOk(depsWith({ rows }), { periodA: OCTOBER, periodB: NOVEMBER, groupBy: "counterparty" });

    assert.equal(payload.groups.length, 21);
    assert.deepEqual(payload.groups[0], { counterparty: "10000000000024", label: "PAYEE 24", status: "new", spentA: "0.00", spentB: "25.00", change: "25.00" });
    assert.deepEqual(payload.groups.at(-1), { others: true, label: "Outros", groupCount: 5, spentA: "0.00", spentB: "15.00", change: "15.00" });
    assertSumsClose(payload);
  });

  it("never folds months", async () => {
    const rows = Array.from({ length: 24 }, (_, index) => {
      const month = `${String(2024 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, "0")}`;
      return purchase(`m-${month}`, `${month}-15`, -(index + 1) * 100);
    });
    const payload = await compareOk(depsWith({ rows }), {
      periodA: { startDate: "2024-01-01", endDate: "2024-12-31" },
      periodB: { startDate: "2025-01-01", endDate: "2025-12-31" },
      groupBy: "month",
    });

    assert.equal(payload.groups.length, 24);
    assert.equal(payload.groups[0]?.month, "2025-12");
    assertSumsClose(payload);
  });
});

describe("compareSpending refuses what it cannot answer (AT5)", () => {
  const INVALID_CASES: readonly { readonly name: string; readonly input: Record<string, unknown>; readonly matches: RegExp }[] = [
    { name: "an end before its start", input: { periodA: OCTOBER, periodB: { startDate: "2026-11-30", endDate: "2026-11-01" } }, matches: /periodB\.endDate must not be before startDate/u },
    { name: "a missing period", input: { periodB: NOVEMBER }, matches: /periodA/u },
    { name: "a date that is not ISO", input: { periodA: { startDate: "01/10/2026", endDate: "2026-10-31" }, periodB: NOVEMBER }, matches: /periodA\.startDate must be YYYY-MM-DD/u },
    { name: "an unknown axis", input: { periodA: OCTOBER, periodB: NOVEMBER, groupBy: "day" }, matches: /groupBy/u },
    { name: "a search that normalizes to nothing", input: { periodA: OCTOBER, periodB: NOVEMBER, search: "LTDA" }, matches: /search/u },
  ];

  for (const { name, input, matches } of INVALID_CASES) {
    it(`refuses ${name} without querying`, async () => {
      const deps = depsWith();
      const result = await handleCompareSpending(deps, input);

      assert.equal(result.isError, true);
      assert.match(textOf(result), matches);
      assert.equal(deps.filters.length, 0);
    });
  }

  it("accepts periods that overlap or come in reverse order, computed as given", async () => {
    const rows = [purchase("x", "2026-10-20", -1_000), purchase("y", "2026-11-05", -500)];
    const reversed = await compareOk(depsWith({ rows }), { periodA: NOVEMBER, periodB: OCTOBER });
    const overlapping = await compareOk(depsWith({ rows }), { periodA: OCTOBER, periodB: { startDate: "2026-10-15", endDate: "2026-11-15" } });

    assert.equal(reversed.change, "5.00");
    assert.equal(overlapping.change, "5.00");
  });

  const REFUSALS: readonly { readonly name: string; readonly options: DepsOptions }[] = [
    { name: "an unavailable connection", options: { unavailable: [{ connectionId: "conn-2", kind: "auth", message: "revoked" }] } },
    { name: "accounts in two currencies", options: { accounts: [account("acc-1"), account("acc-usd", { currency: "USD" })] } },
  ];

  it("turns a store that fails mid-read into a readable error", async () => {
    const deps = depsWith();
    const failing: Deps = {
      ...deps,
      reader: { ...(deps.reader as TransactionReader), query: () => { throw new Error("database is locked"); } },
    };

    const result = await handleCompareSpending(failing, { periodA: OCTOBER, periodB: NOVEMBER });

    assert.equal(result.isError, true);
    assert.equal(textOf(result), "Cannot read transactions: database is locked");
  });

  for (const { name, options } of REFUSALS) {
    it(`refuses ${name} in the same words as summarizeTransactions`, async () => {
      const compared = await handleCompareSpending(depsWith(options), { periodA: OCTOBER, periodB: NOVEMBER });
      const summarized = await handleSummarizeTransactions(depsWith(options), OCTOBER);

      assert.equal(compared.isError, true);
      assert.equal(textOf(compared), textOf(summarized));
    });
  }
});

describe("compareSpending counts card spending the way summarizeTransactions does, in both modes (#41)", () => {
  const rows = [
    ...BILL_CYCLE_ROWS,
    tx({ id: "bill-payment", accountId: "acc-1", localDate: "2026-11-15", occurredAt: "2026-11-15T15:00:00.000Z", amountCents: -20_000, description: "PAGAMENTO FATURA", descriptionNorm: "PAGAMENTO FATURA", categoryId: "05100000" }),
    tx({ id: "bill-payment-in", accountId: "card-1", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-11-15", occurredAt: "2026-11-15T15:00:00.000Z", amountCents: 20_000, categoryId: "05100000", billId: "nov" }),
    tx({ id: "invest-in", accountId: "acc-1", localDate: "2026-11-16", occurredAt: "2026-11-16T15:00:00.000Z", amountCents: -70_000, description: "APLICACAO CDB", descriptionNorm: "APLICACAO CDB", categoryId: "03000000" }),
    tx({ id: "pot-out", accountId: "acc-1", localDate: "2026-10-16", occurredAt: "2026-10-16T15:00:00.000Z", amountCents: 5_000, description: "DINHEIRO RETIRADO META", descriptionNorm: "DINHEIRO RETIRADO META", categoryId: "05060000", operationType: "TRANSFERENCIA_SALDO_RESERVADO" }),
  ];

  /** The cold walk asks each card once, whatever the mode; the summaries after it ask for none. */
  const BILL_CALLS = { bill: ["bills:card-1", "bills:card-2"], date: ["bills:card-1", "bills:card-2"] } as const;

  for (const cardsBy of ["bill", "date"] as const) {
    it(`equals two summarizeTransactions calls with cardsBy: "${cardsBy}"`, async () => {
      const deps = cardSpendingDeps(rows);

      const compared = await compareOk(deps, { periodA: OCTOBER, periodB: NOVEMBER, cardsBy });
      const billCalls = deps.bankCalls.filter((call) => call.startsWith("bills:")).sort();
      const summaryA = await summarizeOk(deps, { ...OCTOBER, cardsBy });
      const summaryB = await summarizeOk(deps, { ...NOVEMBER, cardsBy });

      assert.equal(compared.periodA["spent"], summaryA["spent"]);
      assert.equal(compared.periodB["spent"], summaryB["spent"]);
      assert.equal(cents(compared.change), cents(summaryB["spent"]) - cents(summaryA["spent"]));
      assert.equal(compared.periodA["cardsBy"], cardsBy);
      assert.equal(compared.periodB["cardsBy"], cardsBy);
      assert.deepEqual(compared.periodB["cards"], summaryB["cards"]);
      assert.deepEqual(compared.periodA["saved"], summaryA["saved"]);
      assert.deepEqual(compared.periodB["saved"], summaryB["saved"]);
      assert.deepEqual(compared.periodB["saved"], { deposited: "700.00", withdrawn: "0.00", net: "700.00" });
      assert.deepEqual(billCalls, BILL_CALLS[cardsBy]);
      assert.deepEqual(deps.bankCalls.filter((call) => call.startsWith("bills:")).sort(), BILL_CALLS[cardsBy]);
    });
  }

  it("leaves the bill payment out of both periods", async () => {
    const compared = await compareOk(cardSpendingDeps(rows), { periodA: OCTOBER, periodB: NOVEMBER });

    assert.equal(compared.periodA["spent"], "30.00");
    assert.equal(compared.periodB["spent"], "150.00");
  });

  it("groups a card purchase under its bill's month in each period", async () => {
    const compared = await compareOk(cardSpendingDeps(rows), { periodA: OCTOBER, periodB: NOVEMBER, groupBy: "month" });

    assert.deepEqual(compared.groups.map((group) => [group["month"], group["spentA"], group["spentB"]]).sort(), [
      ["2026-10", "30.00", "0.00"],
      ["2026-11", "0.00", "150.00"],
    ]);
  });

  const FIRST_DAYS_OF_DECEMBER = { startDate: "2026-12-01", endDate: "2026-12-10" };
  const MIXED_ORDERS = [
    { name: "a whole month against a partial range", periodA: NOVEMBER, periodB: FIRST_DAYS_OF_DECEMBER },
    { name: "a partial range against a whole month", periodA: FIRST_DAYS_OF_DECEMBER, periodB: NOVEMBER },
  ];

  for (const { name, periodA, periodB } of MIXED_ORDERS) {
    it(`counts each period the way its own summary does: ${name}`, async () => {
      const deps = cardSpendingDeps(rows);

      const compared = await compareOk(deps, { periodA, periodB });
      const billCalls = deps.bankCalls.filter((call) => call.startsWith("bills:")).sort();

      for (const [period, range] of [[compared.periodA, periodA], [compared.periodB, periodB]] as const) {
        const summary = await summarizeOk(deps, range);
        assert.equal(period["spent"], summary["spent"]);
        assert.equal(period["cardsBy"], summary["cardsBy"]);
        assert.equal(period["cardsByNote"], summary["cardsByNote"]);
      }
      assert.deepEqual(billCalls, ["bills:card-1", "bills:card-2"]);
    });
  }

  it("refuses an unknown cardsBy before asking for bills", async () => {
    const deps = cardSpendingDeps(rows);

    const result = await handleCompareSpending(deps, { periodA: OCTOBER, periodB: NOVEMBER, cardsBy: "invoice" });

    assert.equal(result.isError, true);
    assert.match(textOf(result), /cardsBy/u);
    assert.deepEqual(deps.bankCalls, []);
  });

  it("still compares when the cards' bills cannot be read, and equals two summaries", async () => {
    const deps = cardSpendingDeps(rows, "2026-12-20", ["card-1", "card-2"]);

    const compared = await compareOk(deps, { periodA: OCTOBER, periodB: NOVEMBER });
    const summaryB = await summarizeOk(deps, NOVEMBER);

    assert.equal(compared.periodB["spent"], summaryB["spent"]);
  });
});

async function summarizeOk(deps: ToolDeps, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await handleSummarizeTransactions(deps, input);
  assert.notEqual(result.isError, true, textOf(result));
  return JSON.parse(textOf(result)) as Record<string, unknown>;
}

describe("compareSpending reports the subcategory lower bound per period", () => {
  it("asks each period for the parent group of a subcategory filter", async () => {
    const deps = depsWith();
    await compareOk(deps, { periodA: OCTOBER, periodB: NOVEMBER, categories: ["19010000"] });

    assert.deepEqual(deps.filters.map(({ from, categories }) => [from, categories]), [
      ["2026-10-01", ["19010000"]],
      ["2026-10-01", ["19000000"]],
      ["2026-11-01", ["19010000"]],
      ["2026-11-01", ["19000000"]],
    ]);
  });

  it("lists, inside each period, the group rows that have no subcategory", async () => {
    const rows = [
      purchase("uber", "2026-11-10", -3_000, { categoryId: "19010000" }),
      purchase("fuel", "2026-11-11", -8_000, { categoryId: "19000000" }),
    ];
    const payload = await compareOk(depsWith({ rows }), { periodA: OCTOBER, periodB: NOVEMBER, groupBy: "subcategory" });

    assert.deepEqual(payload.periodA["withoutSubcategory"], []);
    assert.deepEqual(payload.periodB["withoutSubcategory"], [{ category: "19000000", label: "Transporte", count: 1, spent: "80.00" }]);
    assert.deepEqual(payload.groups.map((group) => [group["subcategory"], group["label"]]), [
      ["19000000", "Transporte (sem subcategoria)"],
      ["19010000", "Táxi e transporte privado urbano"],
    ]);
  });

  it("explains subcategories and the lower bound in its description", () => {
    assert.match(COMPARE_SPENDING_DESCRIPTION, /groupBy: "subcategory"/u);
    assert.match(COMPARE_SPENDING_DESCRIPTION, /withoutSubcategory/u);
    assert.doesNotMatch(COMPARE_SPENDING_DESCRIPTION, new RegExp(["get", "Transactions"].join(""), "u"));
  });

  it("explains that each range carries saved while the groups and change compare spending only", () => {
    assert.match(COMPARE_SPENDING_DESCRIPTION, /Each range also carries `saved`/u);
    assert.match(COMPARE_SPENDING_DESCRIPTION, /groups and `change` compare spending only/u);
  });

  it("explains that a card credit the card's own bill lists as a payment is left out", () => {
    assert.match(COMPARE_SPENDING_DESCRIPTION, /A payment to a card that isn't connected still counts\. A card credit the card's own bill lists as a payment is left out too\./u);
  });
});

describe("compareSpending by card", () => {
  it("says it compares card by card with summarizeTransactions' keys", () => {
    assert.match(COMPARE_SPENDING_DESCRIPTION, /`groupBy: "card"` compares card by card, with the same keys as `summarizeTransactions`/u);
    assert.match(COMPARE_SPENDING_DESCRIPTION, /`cardLastFour`/u);
  });
});
