import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { addDays } from "../../../src/core/calendar.ts";
import type { Transaction } from "../../../src/core/transaction.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { handleListRecurringPayments } from "../../../src/mcp/tools/recurring-payments.ts";
import { annualFeeCard } from "../../fixtures/annual-fee-card.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import { fakeSource, type FakeSourceOptions } from "../../fakes/fake-source.ts";
import { fixedClock } from "../../fakes/fixed-clock.ts";
import { tx } from "../../fakes/transaction-builder.ts";

/** In the standard three-connection fixture, each connection holds one bank account and one card. */
const ACCOUNTS = {
  bank1: { accountId: "acc-1", connectionId: "conn-1" },
  card1: { accountId: "acc-2", connectionId: "conn-1" },
  bank2: { accountId: "acc-3", connectionId: "conn-2" },
  bank3: { accountId: "acc-5", connectionId: "conn-3" },
} as const;

type Where = (typeof ACCOUNTS)[keyof typeof ACCOUNTS];

type Item = Readonly<Record<string, unknown>>;

type RecurringPayload = {
  readonly debits: readonly Item[];
  readonly credits: readonly Item[];
  readonly dataThrough: readonly { readonly connectionId: string; readonly through: string }[];
  readonly unavailable?: readonly { readonly connectionId: string }[];
  readonly notice?: string;
};

function message(result: CallToolResult): string {
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  return first.text;
}

function payload(result: CallToolResult): RecurringPayload {
  assert.notEqual(result.isError, true, message(result));
  return JSON.parse(message(result)) as RecurringPayload;
}

type MonthlyOptions = {
  readonly overrides?: Partial<Transaction>;
  /** 1-based month of 2026 holding the first charge. */
  readonly firstMonth?: number;
  readonly day?: number;
};

/** One charge per month, on the 10th from January 2026 unless told otherwise. */
function monthly(where: Where, name: string, amounts: readonly number[], options: MonthlyOptions = {}): readonly Transaction[] {
  const { overrides = {}, firstMonth = 1, day = 10 } = options;
  return amounts.map((amountCents, index) => {
    const localDate = `2026-${String(firstMonth + index).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return tx({
      ...where,
      id: `${name}-${index + 1}`,
      localDate,
      occurredAt: `${localDate}T15:00:00.000Z`,
      amountCents,
      description: name,
      descriptionNorm: name,
      ...overrides,
    });
  });
}

function byAccount(rows: readonly Transaction[]): Readonly<Record<string, readonly Transaction[]>> {
  const grouped: Record<string, Transaction[]> = {};
  for (const row of rows) {
    (grouped[row.accountId] ??= []).push(row);
  }
  return grouped;
}

function run(rows: readonly Transaction[], input: unknown = {}, options: FakeSourceOptions = {}): Promise<CallToolResult> {
  const source = fakeSource({ transactions: byAccount(rows), ...options });
  const deps: ToolDeps = {
    source,
    reader: source.reader,
    writer: source.writer,
    log: fakeLogger(),
    clock: fixedClock(new Date("2026-07-30T12:00:00.000Z")),
  };
  return handleListRecurringPayments(deps, input);
}

function keys(items: readonly Item[]): readonly unknown[] {
  return items.map(({ key }) => key);
}

const SIX = [-5_590, -5_590, -5_590, -5_590, -5_590, -5_590];

describe("listRecurringPayments", () => {
  it("returns at most 24 transaction ids, newest first, while counting every occurrence", async () => {
    const rows = Array.from({ length: 30 }, (_unused, index) => {
      const localDate = addDays("2024-02-10", 30 * index);
      return tx({ ...ACCOUNTS.card1, id: `SERVICE-${String(index).padStart(2, "0")}`, localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents: -1_000, description: "SERVICE", descriptionNorm: "SERVICE" });
    });
    const service = payload(await run(rows)).debits.find(({ key }) => key === "SERVICE");
    assert.equal(service?.["occurrences"], 30);
    const ids = service?.["transactionIds"] as readonly string[];
    assert.equal(ids.length, 24);
    assert.equal(ids[0], "SERVICE-29");
    assert.equal(ids.at(-1), "SERVICE-06");
  });

  it("reports a price increase that persisted with both amounts, and a stable price without one", async () => {
    const rows = [
      ...monthly(ACCOUNTS.card1, "SPOTIFY", [-2_190, -2_190, -2_190, -2_190, -2_390, -2_390]),
      ...monthly(ACCOUNTS.card1, "NETFLIX", SIX),
    ];
    const { debits } = payload(await run(rows));

    const spotify = debits.find(({ key }) => key === "SPOTIFY");
    assert.deepEqual(
      {
        previousAmount: spotify?.["previousAmount"],
        latestAmount: spotify?.["latestAmount"],
        amountChanged: spotify?.["amountChanged"],
        occurrences: spotify?.["occurrences"],
      },
      { previousAmount: "-21.90", latestAmount: "-23.90", amountChanged: true, occurrences: 6 },
    );
    const netflix = debits.find(({ key }) => key === "NETFLIX");
    assert.equal(netflix?.["amountChanged"], false);
    assert.equal(netflix !== undefined && "previousAmount" in netflix, false);
  });

  it("leaves out instalments, one-offs, own transfers and bill payments, but keeps a wrapped annual fee", async () => {
    const annualFee = annualFeeCard.rows.map((row) => tx({ ...row, ...ACCOUNTS.card1 }));
    const rows = [
      ...monthly(ACCOUNTS.card1, "LOJA X", [-3_000, -3_000, -3_000, -3_000]).map((row, index) => ({
        ...row,
        instalmentNumber: index + 1,
        instalmentTotal: 6,
      })),
      ...monthly(ACCOUNTS.card1, "LOJA X", [-12_000], { overrides: { id: "LOJA X one-off 1" }, firstMonth: 2, day: 20 }),
      ...monthly(ACCOUNTS.card1, "LOJA X", [-4_500], { overrides: { id: "LOJA X one-off 2" }, firstMonth: 5, day: 20 }),
      ...monthly(ACCOUNTS.bank1, "PAGAMENTO FATURA", [-150_000, -150_000, -150_000, -150_000], { overrides: { categoryId: "05100000" } }),
      ...monthly(ACCOUNTS.bank1, "TRANSFERENCIA PROPRIA", [-50_000, -50_000, -50_000, -50_000], { overrides: { categoryId: "04000000" } }),
      ...annualFee,
    ];
    const { debits } = payload(await run(rows));

    assert.deepEqual(
      debits.map(({ key, cadence, typicalAmount, occurrences }) => ({ key, cadence, typicalAmount, occurrences })),
      [{ key: "ANUIDADE DIFERENCIADA", cadence: "monthly", typicalAmount: "-55.00", occurrences: 12 }],
    );
  });

  describe("inputs, activity and unavailable connections", () => {
    const stopped = [
      ...monthly(ACCOUNTS.bank2, "ACADEMIA", [-9_900, -9_900, -9_900]),
      ...monthly(ACCOUNTS.bank2, "PADARIA", [-1_234], { firstMonth: 7, day: 20 }),
    ];

    it("hides a recurrence that stopped more than 45 days before its connection's data", async () => {
      const { debits } = payload(await run(stopped));
      assert.deepEqual(keys(debits), []);
    });

    it("shows a stopped recurrence as inactive, with no next date, when asked", async () => {
      const { debits } = payload(await run(stopped, { includeInactive: true }));
      assert.deepEqual(
        debits.map(({ key, status, nextExpectedDate }) => ({ key, status, nextExpectedDate })),
        [{ key: "ACADEMIA", status: "inactive", nextExpectedDate: undefined }],
      );
    });

    it("still lists healthy connections when one is unavailable, with a notice", async () => {
      const rows = [...monthly(ACCOUNTS.bank1, "NETFLIX", SIX), ...monthly(ACCOUNTS.bank3, "SPOTIFY", SIX)];
      const result = payload(await run(rows, {}, { unreachable: { "conn-3": new Error("Nubank is unavailable") } }));

      assert.deepEqual(keys(result.debits), ["NETFLIX"]);
      assert.deepEqual(result.unavailable?.map(({ connectionId }) => connectionId), ["conn-3"]);
      assert.match(result.notice ?? "", /conn-3/);
    });

    const twoAccounts = [...monthly(ACCOUNTS.bank1, "NETFLIX", SIX), ...monthly(ACCOUNTS.bank2, "SPOTIFY", SIX)];
    const filters: readonly { readonly name: string; readonly input: unknown; readonly expected: readonly string[] }[] = [
      { name: "accountId keeps that account's recurrences", input: { accountId: "acc-3" }, expected: ["SPOTIFY"] },
      { name: "connectionId keeps that connection's recurrences", input: { connectionId: "conn-1" }, expected: ["NETFLIX"] },
    ];
    for (const { name, input, expected } of filters) {
      it(name, async () => {
        assert.deepEqual(keys(payload(await run(twoAccounts, input)).debits), expected);
      });
    }

    it("reports an unknown accountId as a tool error", async () => {
      const result = await run(twoAccounts, { accountId: "acc-missing" });
      assert.equal(result.isError, true);
      assert.match(message(result), /Unknown account acc-missing/);
    });

    it("rejects a non-boolean includeInactive as a tool error", async () => {
      const result = await run(twoAccounts, { includeInactive: "yes" });
      assert.equal(result.isError, true);
      assert.match(message(result), /includeInactive/);
    });

    it("reports an unknown connectionId as unavailable or not configured", async () => {
      const result = payload(await run(twoAccounts, { connectionId: "conn-missing" }));
      assert.deepEqual(keys(result.debits), []);
      assert.match(result.notice ?? "", /conn-missing is unavailable or not configured/);
    });

    it("lists a fixed monthly salary as a credit, not a debit", async () => {
      const rows = monthly(ACCOUNTS.bank1, "SALARIO", [500_000, 500_000, 500_000, 500_000], { overrides: { categoryId: "02000000" } });
      const result = payload(await run(rows));
      assert.deepEqual(keys(result.debits), []);
      assert.deepEqual(
        result.credits.map(({ key, typicalAmount }) => ({ key, typicalAmount })),
        [{ key: "SALARIO", typicalAmount: "5000.00" }],
      );
    });
  });
});
