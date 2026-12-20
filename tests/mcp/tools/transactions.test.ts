import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Clock, TransactionFilter, TransactionStore } from "../../../src/core/contracts.ts";
import type { TransactionReader } from "../../../src/core/transactions.ts";
import { CATEGORIES } from "../../../src/core/category.ts";
import {
  handleSummarizeTransactions,
  handleListTransactions,
  LIST_TRANSACTIONS_DESCRIPTION,
  SUMMARIZE_TRANSACTIONS_DESCRIPTION,
} from "../../../src/mcp/tools/transactions.ts";
import { GET_BILL_SUMMARY_DESCRIPTION } from "../../../src/mcp/tools/bills.ts";
import { COMPARE_SPENDING_DESCRIPTION, handleCompareSpending } from "../../../src/mcp/tools/compare-spending.ts";

import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import { fakeSource } from "../../fakes/fake-source.ts";
import { account } from "../../fakes/fake-bank.ts";
import { BILL_CYCLE_ROWS, cardSpendingDeps, spend } from "../../fakes/card-spending.ts";
import { derived, tx } from "../../fakes/transaction-builder.ts";

const RANGE = { startDate: "2026-06-01", endDate: "2026-06-30" };

type StoreFixture = {
  readonly store: TransactionStore;
  readonly filters: TransactionFilter[];
};

type DependencyOptions = {
  readonly rows?: readonly ReturnType<typeof tx>[];
  readonly accounts?: readonly ReturnType<typeof account>[];
  readonly unavailable?: readonly { readonly connectionId: string; readonly kind: "auth"; readonly message: string }[];
  readonly categoriesDown?: boolean;
  readonly clock?: Clock;
};

function recordingStore(rows: readonly ReturnType<typeof tx>[] = []): StoreFixture {
  const filters: TransactionFilter[] = [];
  const store: TransactionStore = {
    syncedLastUpdatedAt: () => undefined,
    replaceAccount: () => 0,
    query: (filter) => {
      filters.push(filter);
      let selected = [...rows].sort(compareRows);
      const after = filter.after;
      if (after !== undefined) {
        selected = selected.filter((row) => comesAfter(row, after));
      }
      if (filter.limit !== undefined) {
        selected = selected.slice(0, filter.limit);
      }
      return selected.map((row) => derived(row));
    },
    byIds: () => [],
    flagMatch: () => [],
    cardRows: () => [],
    dataThrough: (accountIds) => new Map(accountIds.map((accountId) => [connectionFor(accountId), "2026-06-30"])),
    cardsSeen: () => [],
    rememberOwner: () => undefined,
    syncedBillsAt: () => undefined,
    replaceBills: () => undefined,
    bills: () => null,
    billPayments: () => [],
  };
  return { store, filters };
}


function compareRows(left: ReturnType<typeof tx>, right: ReturnType<typeof tx>): number {
  const dateOrder = right.localDate.localeCompare(left.localDate);
  if (dateOrder !== 0) {
    return dateOrder;
  }
  return right.id.localeCompare(left.id);
}

function comesAfter(row: ReturnType<typeof tx>, after: NonNullable<TransactionFilter["after"]>): boolean {
  if (row.localDate < after.localDate) {
    return true;
  }
  if (row.localDate > after.localDate) {
    return false;
  }
  return row.id < after.id;
}

function connectionFor(accountId: string): string {
  if (accountId === "acc-1") {
    return "conn-1";
  }
  return "conn-2";
}

function depsWith(options: DependencyOptions = {}): ToolDeps & { readonly filters: readonly TransactionFilter[] } {
  const source = fakeSource({
    connections: [{
      id: "conn-1",
      institution: "Nubank",
      status: "UPDATED",
      executionStatus: "SUCCESS",
      lastUpdatedAt: new Date("2026-07-25T09:00:00.000Z"),
      parameter: null,
      warnings: [],
      failedLogins: null,
    }],
    accounts: { "conn-1": options.accounts ?? [account("acc-1")] },
  });
  const fixture = recordingStore(options.rows);
  const accounts = options.accounts ?? [account("acc-1")];
  const loadResult = {
    accounts,
    unavailable: options.unavailable ?? [],
  };
  const reader: TransactionReader = {
    load: async () => loadResult,
    query: (filter) => fixture.store.query(filter),
    flagMatch: (filter, match) => fixture.store.flagMatch(filter, match),
    byIds: (ids) => fixture.store.byIds(ids),
    cardRows: (accountId) => fixture.store.cardRows(accountId),
    dataThrough: (accountIds, today) => fixture.store.dataThrough(accountIds, today),
    cardsSeen: () => [],
    bills: (accountId) => fixture.store.bills(accountId),
    billPayments: (filter) => fixture.store.billPayments(filter),
  };
  const clock = options.clock ?? { now: () => new Date("2026-07-01T12:00:00.000Z") };
  return { source, reader, writer: source.writer, clock, log: fakeLogger(), filters: fixture.filters };
}



function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  const first = result.content[0];
  assert.ok(first !== undefined);
  assert.equal(first.type, "text");
  assert.ok(first.text !== undefined);
  return first.text;
}

function lastFilterOf(deps: { readonly filters: readonly TransactionFilter[] }): TransactionFilter | undefined {
  return deps.filters.at(-1);
}

describe("summarizeTransactions", () => {
  const PARAMETER_CASES: readonly {
    readonly name: string;
    readonly input: Record<string, unknown>;
    readonly expected: Partial<TransactionFilter>;
  }[] = [
    { name: "startDate", input: RANGE, expected: { from: "2026-06-01" } },
    { name: "endDate", input: RANGE, expected: { to: "2026-06-30" } },
    { name: "categories", input: { ...RANGE, categories: ["11000000"] }, expected: { categories: ["11000000"] } },
    { name: "the uncategorized filter", input: { ...RANGE, categories: ["none"] }, expected: { categories: ["none"] } },
    { name: "a category mixed with none", input: { ...RANGE, categories: ["11000000", "none"] }, expected: { categories: ["11000000", "none"] } },
    { name: "minAmountCents", input: { ...RANGE, minAmountCents: -5_000 }, expected: { minAmountCents: -5_000 } },
    { name: "maxAmountCents", input: { ...RANGE, maxAmountCents: -100 }, expected: { maxAmountCents: -100 } },
    { name: "accountType", input: { ...RANGE, accountType: "CREDIT" }, expected: { accountType: "CREDIT" } },
    { name: "accountSubtype", input: { ...RANGE, accountSubtype: "CREDIT_CARD" }, expected: { accountSubtype: "CREDIT_CARD" } },
  ];

  for (const { name, input, expected } of PARAMETER_CASES) {
    it(`passes ${name} through to the query`, async () => {
      const deps = depsWith();
      await handleSummarizeTransactions(deps, input);

      const filter = lastFilterOf(deps);
      assert.ok(filter);
      for (const [key, value] of Object.entries(expected)) {
        assert.deepEqual(filter[key as keyof TransactionFilter], value, key);
      }
    });
  }

  it("rejects an invented category at the boundary", async () => {
    const result = await handleSummarizeTransactions(depsWith(), { ...RANGE, categories: ["alimentacao"] });

    assert.equal(result.isError, true);
  });

  it("rejects a numeric id that is not in the category tree", async () => {
    const result = await handleSummarizeTransactions(depsWith(), { ...RANGE, categories: ["11019999"] });

    assert.equal(result.isError, true);
  });

  it("accepts a subcategory id as a filter", async () => {
    const result = await handleSummarizeTransactions(depsWith(), { ...RANGE, categories: ["11010000"] });

    assert.notEqual(result.isError, true);
  });

  it("rejects an end date before the start date", async () => {
    const result = await handleSummarizeTransactions(depsWith(), { startDate: "2026-06-30", endDate: "2026-06-01" });

    assert.equal(result.isError, true);
  });

  const REFUSAL_CASES: readonly { readonly name: string; readonly deps: () => ToolDeps; readonly matches: RegExp }[] = [
    {
      name: "an unavailable connection",
      deps: () => depsWith({ unavailable: [{ connectionId: "conn-2", kind: "auth", message: "revoked" }] }),
      matches: /conn-2/u,
    },
    {
      name: "mixed account currencies",
      deps: () => depsWith({ accounts: [account("acc-1"), account("acc-usd", { currency: "USD" })] }),
      matches: /USD/u,
    },
  ];



  for (const { name, deps, matches } of REFUSAL_CASES) {
    it(`refuses rather than returning a partial total: ${name}`, async () => {
      const result = await handleSummarizeTransactions(deps(), RANGE);

      assert.equal(result.isError, true);
      assert.match(textOf(result), matches);
      assert.doesNotMatch(textOf(result), /"spent"/u);
    });
  }

  it("reads an empty period as empty rather than as a failure", async () => {
    const result = await handleSummarizeTransactions(depsWith(), RANGE);

    assert.notEqual(result.isError, true);
    assert.equal(JSON.parse(textOf(result)).spent, "0.00");
  });

  it("keeps a zero total through serialization", async () => {
    const result = await handleSummarizeTransactions(depsWith({ rows: [tx({ amountCents: 0 })] }), RANGE);

    assert.match(textOf(result), /"spent":"0\.00"/u);
  });

  it("does not trip the currency guard on a foreign purchase", async () => {
    const result = await handleSummarizeTransactions(depsWith({
      rows: [tx({ originalAmountCents: -2_000, originalCurrency: "USD" })],
    }), RANGE);

    assert.notEqual(result.isError, true);
  });

  it("labels groups from our own category list, not the fetched strings", async () => {
    const result = await handleSummarizeTransactions(depsWith({ rows: [tx({ categoryId: "05020000", amountCents: -100 })] }), RANGE);

    assert.equal(JSON.parse(textOf(result)).groups[0].label, CATEGORIES.transfers.pt);
  });

  it("derives today from the injected clock, in Sao Paulo", async () => {
    const result = await handleSummarizeTransactions(depsWith({
      rows: [tx({ localDate: "2026-06-30", amountCents: -100 })],
      clock: { now: () => new Date("2026-07-01T01:00:00.000Z") },
    }), RANGE);

    assert.equal(JSON.parse(textOf(result)).upcoming, undefined);
  });
});

describe("listTransactions", () => {
  const CAP_CASES: readonly { readonly name: string; readonly limit: unknown; readonly ok: boolean }[] = [
    { name: "one row", limit: 1, ok: true },
    { name: "the cap itself", limit: 100, ok: true },
    { name: "one over the cap", limit: 101, ok: false },
    { name: "wildly over the cap", limit: 500, ok: false },
    { name: "zero", limit: 0, ok: false },
    { name: "negative", limit: -1, ok: false },
    { name: "fractional", limit: 1.5, ok: false },
  ];

  for (const { name, limit, ok } of CAP_CASES) {
    it(`enforces the row limit: ${name}`, async () => {
      const result = await handleListTransactions(depsWith({ rows: [tx()] }), { ...RANGE, limit });

      assert.equal(result.isError !== true, ok);
    });
  }

  it("pages forward without repeating or skipping a row", async () => {
    const deps = depsWith({ rows: storeWith(150) });
    const first = await handleListTransactions(deps, { ...RANGE, limit: 100 });
    const firstPayload = JSON.parse(textOf(first));
    const second = await handleListTransactions(deps, { ...RANGE, limit: 100, cursor: firstPayload.cursor });
    const secondPayload = JSON.parse(textOf(second));

    assert.equal(new Set([...idsOf(firstPayload), ...idsOf(secondPayload)]).size, 150);
  });

  it("offers no cursor on the last page", async () => {
    const result = await handleListTransactions(depsWith({ rows: storeWith(10) }), { ...RANGE, limit: 100 });

    assert.equal(JSON.parse(textOf(result)).cursor, undefined);
  });

  it("refuses a cursor issued for different filters", async () => {
    const deps = depsWith({ rows: storeWith(150) });
    const first = await handleListTransactions(deps, { ...RANGE, limit: 100 });
    const { cursor } = JSON.parse(textOf(first));

    const result = await handleListTransactions(deps, {
      startDate: "2026-01-01", endDate: "2026-12-31", limit: 100, cursor,
    });

    assert.equal(result.isError, true);
  });

  it("degrades with a notice instead of refusing when a connection is unavailable", async () => {
    const result = await handleListTransactions(depsWith({
      rows: [tx()],
      accounts: [account("acc-1")],
      unavailable: [{ connectionId: "conn-2", kind: "auth", message: "revoked" }],
    }), { ...RANGE, limit: 10 });

    assert.notEqual(result.isError, true);
    assert.match(textOf(result), /conn-2/u);
  });

  it("returns money as a decimal string", async () => {
    const result = await handleListTransactions(depsWith({ rows: [tx({ amountCents: -8_990 })] }), { ...RANGE, limit: 10 });

    assert.equal(JSON.parse(textOf(result)).transactions[0].amount, "-89.90");
  });
});

function storeWith(count: number): readonly ReturnType<typeof tx>[] {
  return Array.from({ length: count }, (_, index) => tx({ id: `t-${index.toString().padStart(3, "0")}`, amountCents: -(index + 1) * 100 }));
}

function idsOf(payload: { readonly transactions: readonly { readonly id: string }[] }): readonly string[] {
  return payload.transactions.map(({ id }) => id);
}

type GroupPayload = Record<string, unknown> & {
  readonly label: string;
  readonly spent: string;
  readonly received: string;
  readonly total: string;
  readonly count: number;
  readonly sampleIds: readonly string[];
};

type GetPayload = {
  readonly spent: string;
  readonly received: string;
  readonly groupBy: string;
  readonly groups: readonly GroupPayload[];
  readonly upcoming?: { readonly total: string; readonly count: number };
  readonly accountsCovered: number;
  readonly dataThrough: readonly unknown[];
};

/** Decimal string to integer cents, so sums in the tests never pass through a float. */
function centsOf(decimal: string): number {
  const negative = decimal.startsWith("-");
  const [whole = "0", fraction = "0"] = decimal.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (negative) {
    return -cents;
  }
  return cents;
}

function sumOf(groups: readonly GroupPayload[], field: "spent" | "received"): number {
  return groups.reduce((sum, group) => sum + centsOf(group[field]), 0);
}

async function getPayload(deps: ToolDeps, input: Record<string, unknown>): Promise<GetPayload> {
  const result = await handleSummarizeTransactions(deps, input);
  assert.notEqual(result.isError, true, textOf(result));
  return JSON.parse(textOf(result)) as GetPayload;
}

describe("search on both transaction tools (AT2)", () => {
  const TOOLS = [
    { name: "summarizeTransactions", call: (deps: ToolDeps, input: Record<string, unknown>) => handleSummarizeTransactions(deps, input) },
    { name: "listTransactions", call: (deps: ToolDeps, input: Record<string, unknown>) => handleListTransactions(deps, { ...input, limit: 10 }) },
  ] as const;

  const PARSED_CASES: readonly { readonly search: string; readonly expected: TransactionFilter["search"] }[] = [
    { search: "ifood", expected: { kind: "text", term: "IFOOD" } },
    { search: "12.345.678/0001-90", expected: { kind: "document", document: "12345678000190" } },
  ];

  for (const tool of TOOLS) {
    for (const { search, expected } of PARSED_CASES) {
      it(`${tool.name} passes the parsed search ${search} through to the query`, async () => {
        const deps = depsWith();
        await tool.call(deps, { ...RANGE, search });

        assert.deepEqual(lastFilterOf(deps)?.search, expected);
      });
    }

    for (const search of ["LTDA", "SA", "   "]) {
      it(`${tool.name} refuses a search that normalizes to nothing: ${JSON.stringify(search)}`, async () => {
        const deps = depsWith();
        const result = await tool.call(deps, { ...RANGE, search });

        assert.equal(result.isError, true);
        assert.match(textOf(result), /search/u);
        assert.equal(deps.filters.length, 0);
      });
    }
  }

  it("binds a cursor to its search", async () => {
    const deps = depsWith({ rows: storeWith(3) });
    const first = JSON.parse(textOf(await handleListTransactions(deps, { ...RANGE, search: "ifood", limit: 1 })));
    assert.ok(first.cursor);

    const other = await handleListTransactions(deps, { ...RANGE, search: "uber", limit: 1, cursor: first.cursor });
    assert.equal(other.isError, true);
    assert.match(textOf(other), /cursor does not match these filters/u);

    const second = JSON.parse(textOf(await handleListTransactions(deps, { ...RANGE, search: "ifood", limit: 1, cursor: first.cursor })));
    const third = JSON.parse(textOf(await handleListTransactions(deps, { ...RANGE, search: "IFOOD", limit: 1, cursor: second.cursor })));
    assert.deepEqual([...idsOf(first), ...idsOf(second), ...idsOf(third)], ["t-002", "t-001", "t-000"]);
  });
});

describe("summarizeTransactions without groupBy (AT3)", () => {
  const ROWS = [
    tx({ id: "purchase", localDate: "2026-06-10", amountCents: -12_345, categoryId: "11010000" }),
    tx({ id: "refund", localDate: "2026-06-12", amountCents: 2_000, categoryId: "11010000" }),
    tx({ id: "salary", localDate: "2026-06-05", amountCents: 500_000, categoryId: "01000000" }),
    tx({ id: "own-transfer", localDate: "2026-06-06", amountCents: -100_000, categoryId: "04000000" }),
    // Card side: the label alone still excludes there; a checking debit needs its card's credit (ADR-0018).
    tx({ id: "bill-payment", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-06-20", amountCents: -80_000, categoryId: "05100000" }),
    tx({ id: "instalment", localDate: "2026-07-15", amountCents: -9_990, categoryId: "09000000" }),
    tx({ id: "mystery", localDate: "2026-06-25", amountCents: -4_321, categoryId: null }),
  ];
  const INPUT = { startDate: "2026-06-01", endDate: "2026-07-31" };

  /** Captured from `main` at ed3f02e before grouping was generalized. */
  const BASELINE_GROUPS = [
    { category: "01000000", label: "Renda", total: "5000.00", count: 1, sampleIds: ["salary"] },
    { category: "04000000", label: "Transferência mesma titularidade", total: "-1000.00", count: 1, sampleIds: ["own-transfer"] },
    { category: "05000000", label: "Transferências", total: "-800.00", count: 1, sampleIds: ["bill-payment"] },
    { category: "11000000", label: "Alimentos e bebidas", total: "-103.45", count: 2, sampleIds: ["purchase", "refund"] },
    { category: "09000000", label: "Serviços digitais", total: "-99.90", count: 1, sampleIds: ["instalment"] },
    { label: "Uncategorized", total: "-43.21", count: 1, sampleIds: ["mystery"] },
  ];

  const EXPECTED_MONEY = [
    { spent: "0.00", received: "5000.00" },
    { spent: "0.00", received: "0.00" },
    { spent: "0.00", received: "0.00" },
    { spent: "123.45", received: "20.00" },
    { spent: "0.00", received: "0.00" },
    { spent: "43.21", received: "0.00" },
  ];

  it("keeps every existing group field, value and the group order", async () => {
    const payload = await getPayload(depsWith({ rows: ROWS }), INPUT);

    const existingFields = payload.groups.map((group) => Object.fromEntries(Object.entries(group).filter(([key]) => key !== "spent" && key !== "received")));
    assert.deepEqual(existingFields, BASELINE_GROUPS);
  });

  it("adds per-group spent and received that add up to the top-level figures", async () => {
    const payload = await getPayload(depsWith({ rows: ROWS }), INPUT);

    assert.deepEqual(payload.groups.map(({ spent, received }) => ({ spent, received })), EXPECTED_MONEY);
    assert.equal(sumOf(payload.groups, "spent"), centsOf(payload.spent));
    assert.equal(sumOf(payload.groups, "received"), centsOf(payload.received));
  });

  it("keeps the top-level figures and echoes the default grouping", async () => {
    const payload = await getPayload(depsWith({ rows: ROWS }), INPUT);

    assert.equal(payload.spent, "166.66");
    assert.equal(payload.received, "5020.00");
    assert.deepEqual(payload.upcoming, { total: "-99.90", count: 1 });
    assert.equal(payload.accountsCovered, 1);
    assert.deepEqual(payload.dataThrough, [{ connectionId: "conn-1", through: "2026-06-30" }]);
    assert.equal(payload.groupBy, "category");
  });
});

describe("summarizeTransactions groupBy axes (AT4)", () => {
  const HALF_YEAR = { startDate: "2026-01-01", endDate: "2026-06-30" };
  const ACCOUNTS = [account("acc-1"), account("acc-2", { institution: "Itaú", name: "Conta Corrente" })];
  const ACME = "11222333000144";
  const ROWS = [
    tx({ id: "jan-acme", localDate: "2026-01-10", amountCents: -10_000, document: ACME, counterpartyName: "ACME ANTIGA", descriptionNorm: "PIX ACME" }),
    tx({ id: "jan-salary", localDate: "2026-01-05", amountCents: 300_000, categoryId: "01000000", accountId: "acc-2", descriptionNorm: "SALARIO" }),
    tx({ id: "feb-market", localDate: "2026-02-14", amountCents: -25_000, categoryId: "11010000", descriptionNorm: "MERCADO EXTRA" }),
    tx({ id: "mar-market", localDate: "2026-03-03", amountCents: -15_000, categoryId: "11010000", descriptionNorm: "MERCADO EXTRA" }),
    tx({ id: "mar-self", localDate: "2026-03-04", amountCents: -50_000, categoryId: "04000000", accountId: "acc-2", descriptionNorm: "TED MESMA TITULARIDADE" }),
    tx({ id: "mar-bill", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-03-20", amountCents: -40_000, categoryId: "05100000", descriptionNorm: "PAGAMENTO FATURA" }),
    tx({ id: "apr-uber", localDate: "2026-04-08", amountCents: -3_000, categoryId: "08000000", accountId: "acc-2", descriptionNorm: "UBER" }),
    tx({ id: "may-acme", localDate: "2026-05-02", amountCents: -20_000, document: ACME, counterpartyName: "ACME NOVA", descriptionNorm: "PIX ACME" }),
    tx({ id: "jun-acme", localDate: "2026-06-11", amountCents: 5_000, document: ACME, counterpartyName: null, descriptionNorm: "PIX ACME" }),
    tx({ id: "jun-uber", localDate: "2026-06-12", amountCents: -2_000, categoryId: "08000000", descriptionNorm: "UBER" }),
  ];
  const deps = () => depsWith({ rows: ROWS, accounts: ACCOUNTS });

  for (const groupBy of ["category", "month", "merchant", "counterparty", "account"]) {
    it(`adds up and echoes the grouping: ${groupBy}`, async () => {
      const payload = await getPayload(deps(), { ...HALF_YEAR, groupBy });

      assert.equal(payload.groupBy, groupBy);
      assert.equal(sumOf(payload.groups, "spent"), centsOf(payload.spent));
      assert.equal(sumOf(payload.groups, "received"), centsOf(payload.received));
      assert.equal(payload.groups.reduce((sum, group) => sum + group.count, 0), ROWS.length);
    });
  }

  it("groups by month chronologically, keeping excluded rows counted but out of spending", async () => {
    const payload = await getPayload(deps(), { ...HALF_YEAR, groupBy: "month" });

    assert.deepEqual(payload.groups.map((group) => [group["month"], group.label]), [
      ["2026-01", "2026-01"], ["2026-02", "2026-02"], ["2026-03", "2026-03"],
      ["2026-04", "2026-04"], ["2026-05", "2026-05"], ["2026-06", "2026-06"],
    ]);
    const march = payload.groups[2];
    assert.equal(march?.count, 3);
    assert.equal(march?.spent, "150.00");
    assert.equal(march?.total, "-1050.00");
  });

  it("groups by counterparty document, labelled with the most recent name", async () => {
    const payload = await getPayload(deps(), { ...HALF_YEAR, groupBy: "counterparty" });
    const acme = payload.groups.find((group) => group["counterparty"] === ACME);
    const none = payload.groups.find((group) => group.label === "Sem contraparte");

    assert.equal(acme?.label, "ACME NOVA");
    assert.equal(acme?.count, 3);
    assert.equal(none?.count, ROWS.length - 3);
    assert.equal(none?.["counterparty"], undefined);
  });

  it("groups by account, labelled with institution and name", async () => {
    const payload = await getPayload(deps(), { ...HALF_YEAR, groupBy: "account" });

    assert.deepEqual(payload.groups.map((group) => [group["accountId"], group.label]).sort(), [
      ["acc-1", "Nubank · Account acc-1"],
      ["acc-2", "Itaú · Conta Corrente"],
    ]);
  });

  it("groups by merchant on the normalized description", async () => {
    const payload = await getPayload(deps(), { ...HALF_YEAR, groupBy: "merchant" });
    const market = payload.groups.find((group) => group["merchant"] === "MERCADO EXTRA");

    assert.equal(market?.label, "MERCADO EXTRA");
    assert.equal(market?.spent, "400.00");
    assert.equal(payload.groups[0]?.["merchant"], "MERCADO EXTRA");
  });

  it("refuses an invented grouping at the boundary", async () => {
    const result = await handleSummarizeTransactions(deps(), { ...HALF_YEAR, groupBy: "day" });

    assert.equal(result.isError, true);
    assert.match(textOf(result), /groupBy/u);
  });
});

describe("summarizeTransactions caps merchants and counterparties (AT5)", () => {
  const YEAR = { startDate: "2026-01-01", endDate: "2026-06-30" };

  /** Nineteen clear leaders, a tie at the cut, then four small merchants. */
  const SPENDS: readonly { readonly name: string; readonly cents: number }[] = [
    ...Array.from({ length: 19 }, (_, index) => ({ name: `LEADER ${String(index).padStart(2, "0")}`, cents: 27_000 - index * 1_000 })),
    { name: "TIE ALPHA", cents: 6_000 },
    { name: "TIE BRAVO", cents: 6_000 },
    { name: "SMALL 5", cents: 5_000 },
    { name: "SMALL 4", cents: 4_000 },
    { name: "SMALL 3", cents: 3_000 },
    { name: "SMALL 2", cents: 2_000 },
  ];

  function rowsFor(spends: typeof SPENDS, keyOf: (name: string) => Partial<ReturnType<typeof tx>>): ReturnType<typeof tx>[] {
    return spends.flatMap(({ name, cents }, index) => [
      tx({ id: `${index}-a`, localDate: "2026-03-01", amountCents: -(cents / 2), descriptionNorm: name, ...keyOf(name) }),
      tx({ id: `${index}-b`, localDate: "2026-03-02", amountCents: -(cents / 4), descriptionNorm: name, ...keyOf(name) }),
      tx({ id: `${index}-c`, localDate: "2026-03-03", amountCents: -(cents / 4), descriptionNorm: name, ...keyOf(name) }),
    ]);
  }

  const INCOME = [
    tx({ id: "leader-refund", localDate: "2026-03-04", amountCents: 300, descriptionNorm: "LEADER 00" }),
    tx({ id: "bravo-refund", localDate: "2026-03-04", amountCents: 700, descriptionNorm: "TIE BRAVO" }),
  ];

  it("returns the top twenty by spending, then one others group that still adds up", async () => {
    const rows = [...rowsFor(SPENDS, () => ({})), ...INCOME];
    const payload = await getPayload(depsWith({ rows }), { ...YEAR, groupBy: "merchant" });

    assert.equal(payload.groups.length, 21);
    assert.deepEqual(payload.groups.slice(0, 20).map((group) => group["merchant"]), SPENDS.slice(0, 20).map(({ name }) => name));
    const others = payload.groups[20];
    assert.ok(others);
    assert.equal(others["others"], true);
    assert.equal(others.label, "Outros");
    assert.equal(others["groupCount"], 5);
    assert.equal(others["merchant"], undefined);
    assert.equal(others.spent, "200.00");
    assert.equal(others.received, "7.00");
    assert.equal(others.total, "-193.00");
    assert.equal(others.count, 16);
    const folded = rows.filter((row) => ["TIE BRAVO", "SMALL 5", "SMALL 4", "SMALL 3", "SMALL 2"].includes(row.descriptionNorm));
    const expectedSample = [...folded]
      .sort((left, right) => Math.abs(right.amountCents) - Math.abs(left.amountCents) || left.id.localeCompare(right.id))
      .slice(0, 10)
      .map((row) => row.id);
    assert.deepEqual(others.sampleIds, expectedSample);
    assert.equal(sumOf(payload.groups, "spent"), centsOf(payload.spent));
    assert.equal(sumOf(payload.groups, "received"), centsOf(payload.received));
  });

  it("adds no others group when there are exactly twenty merchants", async () => {
    const payload = await getPayload(depsWith({ rows: rowsFor(SPENDS.slice(0, 20), () => ({})) }), { ...YEAR, groupBy: "merchant" });

    assert.equal(payload.groups.length, 20);
    assert.ok(payload.groups.every((group) => group["others"] === undefined));
  });

  it("caps counterparties the same way", async () => {
    const rows = rowsFor(SPENDS, (name) => ({ document: `${SPENDS.findIndex((spend) => spend.name === name)}`.padStart(14, "0"), counterpartyName: name }));
    const payload = await getPayload(depsWith({ rows }), { ...YEAR, groupBy: "counterparty" });

    assert.equal(payload.groups.length, 21);
    assert.equal(payload.groups[20]?.["others"], true);
    assert.equal(payload.groups[19]?.label, "TIE ALPHA");
  });

  it("does not cap months", async () => {
    const rows = Array.from({ length: 24 }, (_, index) => {
      const month = new Date(Date.UTC(2024, 6 + index, 15)).toISOString().slice(0, 10);
      return tx({ id: `m-${index}`, localDate: month, amountCents: -100 });
    });
    const payload = await getPayload(depsWith({ rows }), { startDate: "2024-07-01", endDate: "2026-06-30", groupBy: "month" });

    assert.equal(payload.groups.length, 24);
  });
});

type CardPayload = {
  readonly spent: string;
  readonly cardsBy: string;
  readonly cardsByNote?: string;
  readonly cards?: readonly {
    readonly accountId: string;
    readonly label: string;
    readonly billWindow?: { readonly from: string; readonly to: string; readonly days: number };
    readonly partial?: true;
    readonly closesOn?: string;
  }[];
  readonly groups: readonly Record<string, unknown>[];
  readonly upcoming?: { readonly total: string; readonly count: number };
};

/** Each card's own cycle, a bill too old for getBills, a purchase in early January still on December's open bill, and an instalment due later. */
const CYCLE_EDGE_ROWS = [
  ...BILL_CYCLE_ROWS,
  spend("c2-oct26", "2026-10-26", -4_000, { card: "card-2", billId: "c2-nov" }),
  spend("c-gone", "2026-08-05", -700, { card: "card-1", billId: "gone" }),
  spend("c-open", "2027-01-03", -900, { card: "card-1", billId: null }),
  spend("c-future", "2027-01-10", -1_100, { card: "card-1", billId: null }),
];

async function cardPayload(deps: ToolDeps, input: Record<string, unknown>): Promise<CardPayload> {
  const result = await handleSummarizeTransactions(deps, input);
  assert.notEqual(result.isError, true, textOf(result));
  return JSON.parse(textOf(result)) as CardPayload;
}

function spentByMonth(payload: CardPayload): Readonly<Record<string, unknown>> {
  return Object.fromEntries(payload.groups.map((group) => [group["month"], group["spent"]]));
}

const MONTHS = {
  july: { startDate: "2026-07-01", endDate: "2026-07-31" },
  october: { startDate: "2026-10-01", endDate: "2026-10-31" },
  november: { startDate: "2026-11-01", endDate: "2026-11-30" },
  december: { startDate: "2026-12-01", endDate: "2026-12-31" },
  january: { startDate: "2027-01-01", endDate: "2027-01-31" },
};

describe("summarizeTransactions counts card spending by bill (#41)", () => {
  it("counts a December card purchase in November's bill and keeps a December PIX in December", async () => {
    const deps = cardSpendingDeps(BILL_CYCLE_ROWS);

    const november = await cardPayload(deps, MONTHS.november);
    const october = await cardPayload(deps, MONTHS.october);
    const december = await cardPayload(deps, MONTHS.december);
    const byDate = await cardPayload(deps, { ...MONTHS.november, cardsBy: "date" });

    assert.equal(november.spent, "150.00");
    assert.equal(november.cardsBy, "bill");
    assert.deepEqual(november.cards?.[0], {
      accountId: "card-1",
      label: "Nubank · Account card-1",
      billWindow: { from: "2026-11-09", to: "2026-12-08", days: 30 },
    });
    assert.equal(october.spent, "30.00");
    assert.equal(december.spent, "20.00");
    assert.equal(byDate.spent, "130.00");
    assert.equal(byDate.cardsBy, "date");
    assert.equal(byDate.cards, undefined);
  });

  it("groups a card purchase under its bill's month, and under its own month by date", async () => {
    const deps = cardSpendingDeps(BILL_CYCLE_ROWS);
    const quarter = { startDate: "2026-10-01", endDate: "2026-12-31", groupBy: "month" };

    const byBill = await cardPayload(deps, quarter);
    const byDate = await cardPayload(deps, { ...quarter, cardsBy: "date" });
    const november = await cardPayload(deps, { ...MONTHS.november, groupBy: "month" });

    assert.deepEqual(spentByMonth(byBill), { "2026-10": "30.00", "2026-11": "150.00", "2026-12": "20.00" });
    assert.deepEqual(spentByMonth(byDate), { "2026-11": "130.00", "2026-12": "70.00" });
    assert.deepEqual(spentByMonth(november), { "2026-11": "150.00" });
  });

  const CYCLE_EDGE_CASES: readonly { readonly name: string; readonly range: { readonly startDate: string; readonly endDate: string }; readonly check: (payload: CardPayload) => void }[] = [
    {
      name: "November includes a card closing on the 25th from its own cycle start",
      range: MONTHS.november,
      check: (payload) => {
        assert.equal(payload.spent, "190.00");
        assert.deepEqual(payload.cards?.find(({ accountId }) => accountId === "card-2")?.billWindow, { from: "2026-10-26", to: "2026-11-25", days: 31 });
      },
    },
    {
      name: "a row on a bill getBills no longer returns falls back to the closing day",
      range: MONTHS.july,
      check: (payload) => {
        assert.equal(payload.spent, "7.00");
      },
    },
    {
      name: "the open bill is partial, says when it closes and counts a January purchase that landed on it",
      range: MONTHS.december,
      check: (payload) => {
        assert.equal(payload.spent, "29.00");
        const card = payload.cards?.find(({ accountId }) => accountId === "card-1");
        assert.equal(card?.partial, true);
        assert.equal(card?.closesOn, "2027-01-08");
        assert.equal(payload.upcoming, undefined);
      },
    },
    {
      name: "January spends nothing yet, and its future instalment stays in its upcoming",
      range: MONTHS.january,
      check: (payload) => {
        assert.equal(payload.spent, "0.00");
        assert.deepEqual(payload.upcoming, { total: "-11.00", count: 1 });
      },
    },
  ];

  for (const { name, range, check } of CYCLE_EDGE_CASES) {
    it(name, async () => {
      check(await cardPayload(cardSpendingDeps(CYCLE_EDGE_ROWS, "2027-01-06"), range));
    });
  }

  it("still applies the filters to card rows dated outside the range", async () => {
    const payload = await cardPayload(cardSpendingDeps(BILL_CYCLE_ROWS), { ...MONTHS.november, minAmountCents: -6_000 });

    assert.equal(payload.spent, "50.00");
  });

  it("counts cards by date on a range that is not whole months, says why, and a second call on the warm cache asks the bank for no bills", async () => {
    const deps = cardSpendingDeps(BILL_CYCLE_ROWS);
    const range = { startDate: "2026-11-10", endDate: "2026-11-20" };

    const asked = await cardPayload(deps, range);
    const warmFrom = deps.bankCalls.length;
    const byDate = await cardPayload(deps, { ...range, cardsBy: "date" });

    assert.equal(asked.cardsBy, "date");
    assert.match(asked.cardsByNote ?? "", /whole calendar months/u);
    assert.equal(asked.spent, byDate.spent);
    assert.deepEqual(deps.bankCalls.slice(warmFrom).filter((call) => call.startsWith("bills:")), []);
  });

  it("the walk asks each card for its bills once, and a warm call asks for none", async () => {
    const deps = cardSpendingDeps(BILL_CYCLE_ROWS);

    await cardPayload(deps, MONTHS.november);
    const billCalls = deps.bankCalls.filter((call) => call.startsWith("bills:")).sort();
    await cardPayload(deps, MONTHS.november);

    assert.deepEqual(billCalls, ["bills:card-1", "bills:card-2"]);
    assert.deepEqual(deps.bankCalls.filter((call) => call.startsWith("bills:")).sort(), ["bills:card-1", "bills:card-2"]);
  });

  for (const cardsBy of ["invoice", null]) {
    it(`refuses cardsBy ${JSON.stringify(cardsBy)} before asking for bills`, async () => {
      const deps = cardSpendingDeps(BILL_CYCLE_ROWS);

      const result = await handleSummarizeTransactions(deps, { ...MONTHS.november, cardsBy });

      assert.equal(result.isError, true);
      assert.match(textOf(result), /cardsBy/u);
      assert.deepEqual(deps.bankCalls, []);
    });
  }

  it("still answers in both modes when the cards' bills cannot be read, the transactions being saved without them", async () => {
    const deps = cardSpendingDeps(BILL_CYCLE_ROWS, "2026-12-20", ["card-1", "card-2"]);

    const byBill = await handleSummarizeTransactions(deps, MONTHS.november);
    const byDate = await cardPayload(deps, { ...MONTHS.november, cardsBy: "date" });

    assert.notEqual(byBill.isError, true);
    assert.equal(byDate.spent, "130.00");
  });
});

describe("spending tool descriptions point at stale connections", () => {
  const descriptions = {
    summarizeTransactions: SUMMARIZE_TRANSACTIONS_DESCRIPTION,
    listTransactions: LIST_TRANSACTIONS_DESCRIPTION,
    getBillSummary: GET_BILL_SUMMARY_DESCRIPTION,
    compareSpending: COMPARE_SPENDING_DESCRIPTION,
  };

  for (const [name, description] of Object.entries(descriptions)) {
    it(`${name} tells the agent to mention a connection listSources reports as stale`, () => {
      assert.match(description, /`listSources` reports .*stale/s);
      assert.doesNotMatch(description, /getTransactions\b/);
    });
  }

  it("summarizeTransactions says which days are missing from the totals", () => {
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /days after `dataThrough` are missing from these totals/);
  });

  it("getBillSummary says posted is missing the recent days", () => {
    assert.match(GET_BILL_SUMMARY_DESCRIPTION, /`posted` is missing the recent days/);
  });
});

describe("listTransactions explains the identity provenance", () => {
  it("says identity means the counterparty is the user's own CPF", () => {
    assert.match(LIST_TRANSACTIONS_DESCRIPTION, /`identity` means the counterparty is the user's own CPF, so it is a transfer between their own accounts/);
  });
});

describe("the subcategory lower bound at the request level", () => {
  it("asks summarizeTransactions' store for the parent group of a subcategory filter, unpaged", async () => {
    const deps = depsWith();
    await handleSummarizeTransactions(deps, { ...RANGE, categories: ["19010000", "11020000"] });

    assert.deepEqual(deps.filters.map((filter) => filter.categories), [["19010000", "11020000"], ["19000000", "11000000"]]);
    assert.equal(deps.filters[1]?.limit, undefined);
    assert.equal(deps.filters[1]?.after, undefined);
    assert.deepEqual({ ...deps.filters[1], categories: undefined }, { ...deps.filters[0], categories: undefined });
  });

  it("asks for nothing more when the filter names only groups", async () => {
    const deps = depsWith();
    await handleSummarizeTransactions(deps, { ...RANGE, categories: ["19000000"] });

    assert.equal(deps.filters.length, 1);
  });

  it("asks listTransactions' store for the coverage without its page size or cursor", async () => {
    const deps = depsWith();
    await handleListTransactions(deps, { ...RANGE, categories: ["11020000"], limit: 5 });

    assert.equal(deps.filters.length, 2);
    assert.equal(deps.filters[0]?.limit, 6);
    assert.deepEqual(deps.filters[1]?.categories, ["11000000"]);
    assert.equal(deps.filters[1]?.limit, undefined);
    assert.equal(deps.filters[1]?.after, undefined);
  });

  it("reports an empty withoutSubcategory when the group has no rows without one", async () => {
    const rows = [tx({ id: "uber", accountId: "acc-1", localDate: "2026-06-10", categoryId: "19010000", amountCents: -3_000 })];
    const deps = depsWith({ rows });
    const result = await handleSummarizeTransactions(deps, { ...RANGE, groupBy: "subcategory" });
    const payload = JSON.parse(textOf(result));

    // The bill-payment candidate read reaches days before the range (ADR-0018); only the request's own reads count here.
    assert.equal(deps.filters.filter((filter) => filter.from === RANGE.startDate).length, 1, "grouping alone needs no coverage query");
    assert.deepEqual(payload.withoutSubcategory, []);
    assert.deepEqual(payload.groups.map((group: { subcategory: string; label: string }) => [group.subcategory, group.label]), [["19010000", "Táxi e transporte privado urbano"]]);
  });
});

describe("the subcategory descriptions", () => {
  for (const [name, description] of [["summarizeTransactions", SUMMARIZE_TRANSACTIONS_DESCRIPTION], ["listTransactions", LIST_TRANSACTIONS_DESCRIPTION]] as const) {
    it(`${name} explains subcategories and the lower bound`, () => {
      assert.match(description, /subcategory/u);
      assert.match(description, /withoutSubcategory/u);
      assert.doesNotMatch(description, new RegExp(["get", "Transactions"].join(""), "u"));
    });
  }

  it("summarizeTransactions offers the subcategory grouping", () => {
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /groupBy: "subcategory"/u);
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /lower bound/u);
  });
});

describe("subcategories count card spending by bill like categories do (#41, #44)", () => {
  const onCard = (id: string, localDate: string, amountCents: number, landed: { readonly billId: string; readonly categoryId: string }) => ({ ...spend(id, localDate, amountCents, { card: "card-1", billId: landed.billId }), categoryId: landed.categoryId });
  /** November's bill holds a December ride and a December fuel stop; October's holds a November ride; a November PIX is Transportation with no subcategory. */
  const ROWS = [
    onCard("c-ride-dec03", "2026-12-03", -5_000, { billId: "nov", categoryId: "19010000" }),
    onCard("c-fuel-dec04", "2026-12-04", -8_000, { billId: "nov", categoryId: "19000000" }),
    onCard("c-ride-nov05", "2026-11-05", -3_000, { billId: "oct", categoryId: "19010000" }),
    { ...spend("pix-nov10", "2026-11-10", -2_000, "checking"), categoryId: "19000000" },
  ];

  type SubcategoryPayload = CardPayload & { readonly withoutSubcategory?: readonly Record<string, unknown>[] };

  const subcategoryPayload = async (input: Record<string, unknown>): Promise<SubcategoryPayload> => cardPayload(cardSpendingDeps(ROWS), { ...MONTHS.november, ...input }) as Promise<SubcategoryPayload>;

  const bySubcategory = (payload: SubcategoryPayload): readonly unknown[] => payload.groups.map((group) => [group["subcategory"], group["label"], group["spent"]]);

  it("groups by subcategory on the bill a card row landed on, by default", async () => {
    const payload = await subcategoryPayload({ groupBy: "subcategory" });

    assert.equal(payload.cardsBy, "bill");
    assert.equal(payload.spent, "150.00");
    assert.deepEqual(bySubcategory(payload), [
      ["19000000", "Transporte (sem subcategoria)", "100.00"],
      ["19010000", "Táxi e transporte privado urbano", "50.00"],
    ]);
    assert.deepEqual(payload.withoutSubcategory, [{ category: "19000000", label: "Transporte", count: 2, spent: "100.00" }]);
  });

  it("groups by subcategory on each row's own date with cardsBy: \"date\"", async () => {
    const payload = await subcategoryPayload({ groupBy: "subcategory", cardsBy: "date" });

    assert.equal(payload.spent, "50.00");
    assert.deepEqual(bySubcategory(payload), [
      ["19010000", "Táxi e transporte privado urbano", "30.00"],
      ["19000000", "Transporte (sem subcategoria)", "20.00"],
    ]);
    assert.deepEqual(payload.withoutSubcategory, [{ category: "19000000", label: "Transporte", count: 1, spent: "20.00" }]);
  });

  it("reads the lower bound of a subcategory filter by bill too, so a card row dated after the range still counts", async () => {
    const byBill = await subcategoryPayload({ categories: ["19010000"] });
    const byDate = await subcategoryPayload({ categories: ["19010000"], cardsBy: "date" });

    assert.equal(byBill.spent, "50.00");
    assert.deepEqual(byBill.withoutSubcategory, [{ category: "19000000", label: "Transporte", count: 2, spent: "100.00" }]);
    assert.equal(byDate.spent, "30.00");
    assert.deepEqual(byDate.withoutSubcategory, [{ category: "19000000", label: "Transporte", count: 1, spent: "20.00" }]);
  });

  it("gives compareSpending the same lower bound as a summary of each range", async () => {
    const deps = cardSpendingDeps(ROWS);
    const compared = await handleCompareSpending(deps, { periodA: MONTHS.october, periodB: MONTHS.november, categories: ["19010000"] });
    const payload = JSON.parse(textOf(compared)) as { periodA: Record<string, unknown>; periodB: Record<string, unknown> };
    const october = await cardPayload(deps, { ...MONTHS.october, categories: ["19010000"] }) as SubcategoryPayload;
    const november = await cardPayload(deps, { ...MONTHS.november, categories: ["19010000"] }) as SubcategoryPayload;

    assert.deepEqual(payload.periodA["withoutSubcategory"], october.withoutSubcategory);
    assert.deepEqual(payload.periodB["withoutSubcategory"], november.withoutSubcategory);
    assert.deepEqual(payload.periodB["withoutSubcategory"], [{ category: "19000000", label: "Transporte", count: 2, spent: "100.00" }]);
  });
});

describe("the descriptions explain money set aside", () => {
  for (const [name, description] of [["summarizeTransactions", SUMMARIZE_TRANSACTIONS_DESCRIPTION], ["compareSpending", COMPARE_SPENDING_DESCRIPTION]] as const) {
    it(`${name} says saved is not spending and is omitted when nothing was set aside`, () => {
      assert.match(description, /`saved`/u);
      assert.match(description, /not spending/u);
      assert.match(description, /omitted when nothing was set aside/u);
      assert.doesNotMatch(description, new RegExp(["get", "Transactions"].join(""), "u"));
    });
  }

  it("summarizeTransactions keeps interest and dividends in received", () => {
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /Interest and dividends \(`03060000`\) still count as `received`/u);
  });

  it("summarizeTransactions leaves out a card credit the card's own bill lists as a payment, and keeps refunds", () => {
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /A card credit that the card's own bill lists as a payment \(same amount, same day\) is left out too, even when the paying account isn't connected; refunds and reversals still count as received\./u);
  });
});

describe("the match descriptions", () => {
  const descriptions = {
    summarizeTransactions: SUMMARIZE_TRANSACTIONS_DESCRIPTION,
    listTransactions: LIST_TRANSACTIONS_DESCRIPTION,
    compareSpending: COMPARE_SPENDING_DESCRIPTION,
  };

  for (const [name, description] of Object.entries(descriptions)) {
    it(`${name} explains match, its rules and its exclusions`, () => {
      assert.match(description, /`match`/u);
      assert.match(description, /`exclude`/u);
      assert.match(description, /only exist on bank rows/u);
      assert.match(description, /backreferences, lookarounds, nested quantifiers .* and more than three variable repeats/u);
      assert.doesNotMatch(description, new RegExp(["get", "Transactions"].join(""), "u"));
    });
  }

  for (const [name, description] of [["summarizeTransactions", SUMMARIZE_TRANSACTIONS_DESCRIPTION], ["compareSpending", COMPARE_SPENDING_DESCRIPTION]] as const) {
    it(`${name} says when to reach for a match`, () => {
      assert.match(description, /- You need a total that one filter cannot express/u);
    });
  }

  it("listTransactions binds the cursor to the match too", () => {
    assert.match(LIST_TRANSACTIONS_DESCRIPTION, /The cursor belongs to the exact filters used for the request, `search` and `match` included\./u);
  });
});

describe("the group descriptions", () => {
  for (const [name, description] of [["summarizeTransactions", SUMMARIZE_TRANSACTIONS_DESCRIPTION], ["compareSpending", COMPARE_SPENDING_DESCRIPTION]] as const) {
    it(`${name} says group uses the saved match and counts cards by purchase date unless cardsBy is passed`, () => {
      assert.match(description, /`group` takes the name of a saved spending group and uses its saved `match`, so it cannot be combined with `match`/u);
      assert.match(description, /With `group`, card purchases count by purchase date unless you pass `cardsBy`/u);
      assert.match(description, /`getSpendingGroupsStatus`/u);
    });
  }

  it("listTransactions says group lists what the saved match catches", () => {
    assert.match(LIST_TRANSACTIONS_DESCRIPTION, /`group` takes the name of a saved spending group and lists the rows its saved `match` catches\. It cannot be combined with `match`\./u);
  });
});

describe("the card descriptions", () => {
  it("explains grouping and filtering by card in summarizeTransactions and listTransactions, never with the old tool name", () => {
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /grouped by category, subcategory, month, merchant, counterparty, account or card/u);
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /`groupBy: "card"` gives one group per card/u);
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /`ownCard: true`/u);
    assert.match(SUMMARIZE_TRANSACTIONS_DESCRIPTION, /`listCards`/u);
    for (const description of [SUMMARIZE_TRANSACTIONS_DESCRIPTION, LIST_TRANSACTIONS_DESCRIPTION]) {
      assert.match(description, /`cardLastFour`/u);
      assert.match(description, /`cardId`/u);
      assert.doesNotMatch(description, new RegExp(["get", "Transactions\\b"].join(""), "u"));
    }
  });
});
