import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { handleGetInvestments } from "../../../src/mcp/tools/investments.ts";
import { handleListInvestmentTransactions } from "../../../src/mcp/tools/investment-transactions.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import type { FakeFetch } from "../../fakes/fake-fetch.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import {
  HELD_CDB,
  HELD_CDB_BUY,
  HELD_CDB_SELL,
  HELD_FUND,
  HELD_FUND_BUY,
  HELD_STOCK,
  investmentHistory,
  investmentListRequests,
  investmentTransactionRequests,
  movementRow,
  pluggyInvestmentSource,
  prefixedHistory,
  withAnswer,
  WITHDRAWN_CDB_BUY,
  WITHDRAWN_CDB_SELL,
  WITHDRAWN_TREASURY,
  type ConnectionHistory,
  type InvestmentNetwork,
  type WireRow,
} from "../../fakes/pluggy-investments.ts";

type Movement = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly date: string;
  readonly type: string;
  readonly gross: string;
  readonly net?: string;
  readonly incomeTax?: string;
  readonly iof?: string;
  readonly currency: string;
  readonly connectionId: string;
  readonly positionId: string;
};
type Total = Readonly<Record<string, unknown>> & { readonly currency: string; readonly type: string };
type NoHistory = Readonly<Record<string, unknown>> & { readonly positionId: string; readonly connectionId: string };
type Payload = {
  readonly movements: readonly Movement[];
  readonly totals: readonly Total[];
  readonly totalMovements: number;
  readonly hasMore: boolean;
  readonly nextCursor?: string;
  readonly noHistoryFromBank: readonly NoHistory[];
  readonly unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[];
};
type Call = { readonly isError: boolean | undefined; readonly text: string; readonly fetch: FakeFetch };

function depsFor(source: ToolDeps["source"]): ToolDeps {
  return { source, log: fakeLogger(), reader: null, writer: null, clock: { now: () => new Date("2026-12-14T12:00:00.000Z") } };
}

async function call(network: InvestmentNetwork, input: unknown): Promise<Call> {
  const { source, fetch } = pluggyInvestmentSource(network);
  const result = await handleListInvestmentTransactions(depsFor(source), input);
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  return { isError: result.isError, text: first.text, fetch };
}

async function historyFrom(network: InvestmentNetwork, input: unknown = {}): Promise<Payload> {
  const { isError, text } = await call(network, input);
  assert.equal(isError, undefined, text);
  return JSON.parse(text) as Payload;
}

async function allPages(network: InvestmentNetwork, input: Readonly<Record<string, unknown>>): Promise<readonly Payload[]> {
  const pages: Payload[] = [];
  let cursor: string | undefined;
  do {
    let pageInput = input;
    if (cursor !== undefined) {
      pageInput = { ...input, cursor };
    }
    const page = await historyFrom(network, pageInput);
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== undefined && pages.length < 20);
  return pages;
}

/** Decimal strings from the tool always carry two decimals, so dropping the point gives cents. */
function cents(decimal: string | undefined): number {
  if (decimal === undefined) {
    return 0;
  }
  return Number(decimal.replace(".", ""));
}

function decimal(value: number): string {
  return `${Math.trunc(value / 100)}.${String(value % 100).padStart(2, "0")}`;
}

/** The totals the listed movements imply, recomputed by the test from the rows alone. */
function expectedTotals(movements: readonly Movement[]): readonly Total[] {
  const types = ["buy", "sell", "tax", "transfer"];
  const groups = new Map<string, Movement[]>();
  for (const movement of movements) {
    const key = `${movement.currency}|${types.indexOf(movement.type)}`;
    groups.set(key, [...(groups.get(key) ?? []), movement]);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, rows]) => {
      const first = rows[0]!;
      const total: Record<string, unknown> = {
        currency: first.currency,
        type: first.type,
        count: rows.length,
        gross: decimal(rows.reduce((sum, row) => sum + cents(row.gross), 0)),
        incomeTax: decimal(rows.reduce((sum, row) => sum + cents(row.incomeTax), 0)),
        iof: decimal(rows.reduce((sum, row) => sum + cents(row.iof), 0)),
      };
      const missing = rows.filter((row) => row.net === undefined).length;
      if (missing === 0) {
        total.net = decimal(rows.reduce((sum, row) => sum + cents(row.net), 0));
      } else {
        total.netMissing = missing;
      }
      return total as Total;
    });
}

function sell(id: string, date: string, gross: number, { incomeTax, iof }: { readonly incomeTax: number; readonly iof: number }): WireRow {
  return movementRow(HELD_CDB_SELL, {
    id,
    date: `${date}T00:00:00.000Z`,
    tradeDate: `${date}T00:00:00.000Z`,
    amount: gross,
    netAmount: gross - incomeTax - iof,
    expenses: { incomeTax, iof, iofProvision: null },
  });
}

const EXTRA_SELLS = [
  sell("extra-a", "2026-04-01", 300, { incomeTax: 12.34, iof: 0 }),
  sell("extra-b", "2026-04-01", 250.5, { incomeTax: 0, iof: 1.5 }),
  sell("extra-c", "2026-05-20", 800, { incomeTax: 40, iof: 0 }),
] as const;

function withExtraSells(): ConnectionHistory {
  return withAnswer(investmentHistory(), HELD_CDB.id, [HELD_CDB_BUY, HELD_CDB_SELL, ...EXTRA_SELLS]);
}

describe("listInvestmentTransactions", () => {
  describe("AT2: totals per type over a range equal the sum of the listed movements, across pages", () => {
    const network: InvestmentNetwork = { "conn-1": withExtraSells() };
    const range = { from: "2026-03-05", to: "2026-06-30" };
    const inRange = [HELD_FUND_BUY.id, "extra-a", "extra-b", "extra-c", WITHDRAWN_CDB_SELL.id];

    it("pages through exactly the movements within both inclusive bounds, newest first, with stable totals", async () => {
      const pages = await allPages(network, { ...range, limit: 2 });

      const listed = pages.flatMap((page) => page.movements);
      assert.equal(pages.length, 3);
      assert.deepEqual(listed.map(({ id }) => id), [WITHDRAWN_CDB_SELL.id, "extra-c", "extra-a", "extra-b", HELD_FUND_BUY.id]);
      assert.deepEqual([...listed.map(({ id }) => id)].sort(), [...inRange].sort());
      assert.deepEqual(pages.map(({ hasMore }) => hasMore), [true, true, false]);
      for (const page of pages) {
        assert.deepEqual(page.totals, expectedTotals(listed));
        assert.equal(page.totalMovements, inRange.length);
      }
    });

    it("totals the sells with a net and leaves the net out of a buy total missing one", async () => {
      const payload = await historyFrom(network, range);

      assert.deepEqual(payload.totals, [
        { currency: "BRL", type: "buy", count: 1, gross: "500.00", incomeTax: "0.00", iof: "0.00", netMissing: 1 },
        { currency: "BRL", type: "sell", count: 4, gross: "3350.50", incomeTax: "102.34", iof: "21.50", net: "3226.66" },
      ]);
    });

    it("returns only sell movements and only the sell total for type sell", async () => {
      const payload = await historyFrom(network, { type: "sell" });

      assert.ok(payload.movements.length > 0);
      assert.ok(payload.movements.every((movement) => movement.type === "sell"));
      assert.deepEqual(payload.totals.map(({ type }) => type), ["sell"]);
      assert.deepEqual(payload.totals, expectedTotals(payload.movements));
    });

    const dayCases = [
      { name: "from and to on the fund BUY's calendar day", input: { from: "2026-03-05", to: "2026-03-05" }, expected: [HELD_FUND_BUY.id] },
      { name: "the day before it", input: { from: "2026-03-04", to: "2026-03-04" }, expected: [] },
      { name: "an open start", input: { to: "2026-02-10" }, expected: [HELD_CDB_BUY.id, WITHDRAWN_CDB_BUY.id] },
      { name: "an open end", input: { from: "2026-06-30" }, expected: [HELD_CDB_SELL.id, WITHDRAWN_CDB_SELL.id] },
    ] as const;

    for (const dayCase of dayCases) {
      it(`selects by calendar day, T03:00Z included: ${dayCase.name}`, async () => {
        const payload = await historyFrom({ "conn-1": investmentHistory() }, dayCase.input);

        assert.deepEqual(payload.movements.map(({ id }) => id), dayCase.expected);
      });
    }
  });

  describe("AT3: the no-history list ignores the filter, and a real zero is not no history", () => {
    it("keeps naming the empty positions when the range excludes the held CDB", async () => {
      const network: InvestmentNetwork = { "conn-1": investmentHistory() };

      const payload = await historyFrom(network, { from: "2026-03-01", to: "2026-07-01" });

      assert.ok(payload.movements.every((movement) => movement.positionId !== HELD_CDB.id));
      assert.deepEqual(payload.noHistoryFromBank.map(({ positionId, withdrawn }) => ({ positionId, withdrawn })), [
        { positionId: HELD_STOCK.id, withdrawn: undefined },
        { positionId: WITHDRAWN_TREASURY.id, withdrawn: true },
      ]);
    });

    it("leaves getInvestments hiding both withdrawn positions on the same network", async () => {
      const { source } = pluggyInvestmentSource({ "conn-1": investmentHistory() });

      const result = await handleGetInvestments(depsFor(source), {});

      const first = result.content[0];
      assert.ok(first !== undefined && first.type === "text");
      const ids = (JSON.parse(first.text) as { positions: { id: string }[] }).positions.map(({ id }) => id);
      assert.deepEqual([...ids].sort(), [HELD_CDB.id, HELD_FUND.id, HELD_STOCK.id].sort());
    });
  });

  describe("AT4: unknown types and failing positions make the connection unavailable, not wrong", () => {
    const clean = prefixedHistory("b-");
    const failures = [
      {
        name: "a movement with type INTEREST",
        history: withAnswer(investmentHistory(), HELD_CDB.id, [movementRow(HELD_CDB_SELL, { type: "INTEREST" })]),
        kind: "bad-response",
        message: /INTEREST/u,
      },
      {
        name: "a movement with a null type",
        history: withAnswer(investmentHistory(), HELD_CDB.id, [movementRow(HELD_CDB_SELL, { type: null })]),
        kind: "bad-response",
        message: /type: null/u,
      },
      {
        name: "a 500 on one position's history",
        history: withAnswer(investmentHistory(), HELD_FUND.id, 500),
        kind: "unavailable",
        message: new RegExp(`investment transactions ${HELD_FUND.id}`, "u"),
      },
    ] as const;

    for (const failure of failures) {
      it(`lists conn-1 as unavailable for ${failure.name} and keeps conn-2`, async () => {
        const payload = await historyFrom({ "conn-1": failure.history, "conn-2": clean });

        assert.equal(payload.unavailable.length, 1);
        assert.equal(payload.unavailable[0]?.connectionId, "conn-1");
        assert.equal(payload.unavailable[0]?.kind, failure.kind);
        assert.match(payload.unavailable[0]?.message ?? "", failure.message);
        assert.ok(payload.movements.every((movement) => movement.connectionId === "conn-2"));
        assert.ok(payload.noHistoryFromBank.every((entry) => entry.connectionId === "conn-2"));
        assert.equal(payload.movements.length, 5);
        assert.equal(payload.noHistoryFromBank.length, 2);
        assert.deepEqual(payload.totals, expectedTotals(payload.movements));
      });
    }

    it("returns isError when every selected connection fails", async () => {
      const broken = withAnswer(investmentHistory(), HELD_FUND.id, 500);

      const { isError, text } = await call({ "conn-1": broken, "conn-2": withAnswer(clean, `b-${HELD_FUND.id}`, 500) }, {});

      assert.equal(isError, true);
      assert.match(text, /no investment history could be collected/u);
    });
  });

  describe("AT5: every input reaches the result, and bad input is refused before any provider call", () => {
    const network: InvestmentNetwork = { "conn-1": investmentHistory(), "conn-2": prefixedHistory("b-") };

    it("asks only conn-2 for its positions and their histories", async () => {
      const { isError, text, fetch } = await call(network, { connectionId: "conn-2" });

      assert.equal(isError, undefined, text);
      assert.deepEqual(investmentListRequests(fetch), ["/investments?itemId=conn-2&pageSize=500&page=1"]);
      const histories = investmentTransactionRequests(fetch);
      assert.equal(histories.length, 5);
      assert.ok(histories.every((path) => path.startsWith("/investments/b-")));
      const payload = JSON.parse(text) as Payload;
      assert.ok(payload.movements.every((movement) => movement.connectionId === "conn-2"));
    });

    const refused = [
      { name: "an unconfigured connectionId", input: { connectionId: "conn-9" }, message: /Unknown connectionId: conn-9/u },
      { name: "from after to", input: { from: "2026-05-02", to: "2026-05-01" }, message: /to must not be before from/u },
      { name: "a malformed from", input: { from: "2026-5-1" }, message: /from must be YYYY-MM-DD/u },
      { name: "a malformed to", input: { to: "01/05/2026" }, message: /to must be YYYY-MM-DD/u },
      { name: "a from with text before the date", input: { from: "x2026-05-01" }, message: /from must be YYYY-MM-DD/u },
      { name: "a to with text after the date", input: { to: "2026-05-011" }, message: /to must be YYYY-MM-DD/u },
      { name: "two bad inputs at once, naming both", input: { limit: 0, type: "interest" }, message: /type .+; limit /u },
      { name: "an input that is not an object", input: null, message: /: input /u },
      { name: "limit 0", input: { limit: 0 }, message: /limit/u },
      { name: "limit 101", input: { limit: 101 }, message: /limit/u },
      { name: "an unknown type", input: { type: "interest" }, message: /type/u },
      { name: "a non-base64 cursor", input: { cursor: "!!!" }, message: /cursor is not valid base64url JSON/u },
    ] as const;

    for (const refusal of refused) {
      it(`refuses ${refusal.name} without a request`, async () => {
        const { isError, text, fetch } = await call(network, refusal.input);

        assert.equal(isError, true);
        assert.match(text, refusal.message);
        assert.equal(fetch.requests.length, 0);
      });
    }

    const mismatches = [
      { name: "another type", input: { type: "buy" } },
      { name: "another range", input: { type: "sell", from: "2026-01-01" } },
      { name: "another connection", input: { type: "sell", connectionId: "conn-1" } },
    ] as const;

    for (const mismatch of mismatches) {
      it(`refuses a type sell cursor reused with ${mismatch.name}`, async () => {
        const first = await historyFrom(network, { type: "sell", limit: 1 });
        assert.ok(first.nextCursor !== undefined);

        const { isError, text, fetch } = await call(network, { ...mismatch.input, limit: 1, cursor: first.nextCursor });

        assert.equal(isError, true);
        assert.match(text, /cursor does not match this filter/u);
        assert.equal(fetch.requests.length, 0);
      });
    }

    it("follows a cursor within one connection and refuses it on another", async () => {
      const first = await historyFrom(network, { connectionId: "conn-2", limit: 1 });
      assert.ok(first.nextCursor !== undefined);

      const second = await historyFrom(network, { connectionId: "conn-2", limit: 1, cursor: first.nextCursor });
      const elsewhere = await call(network, { connectionId: "conn-1", limit: 1, cursor: first.nextCursor });

      assert.notDeepEqual(second.movements.map(({ id }) => id), first.movements.map(({ id }) => id));
      assert.equal(second.movements[0]?.connectionId, "conn-2");
      assert.equal(elsewhere.isError, true);
      assert.match(elsewhere.text, /cursor does not match this filter/u);
    });

    it("reports no more pages when the page holds exactly the remaining movements", async () => {
      const payload = await historyFrom({ "conn-1": investmentHistory() }, { limit: 5 });

      assert.equal(payload.movements.length, 5);
      assert.equal(payload.hasMore, false);
      assert.equal("nextCursor" in payload, false);
    });

    it("returns 100 movements by default and the 101st on the next page", async () => {
      const many = Array.from({ length: 101 }, (_, index) => sell(`many-${String(index).padStart(3, "0")}`, "2026-08-01", 10, { incomeTax: 0, iof: 0 }));
      const crowded: InvestmentNetwork = { "conn-1": withAnswer(investmentHistory(), HELD_CDB.id, many) };

      const first = await historyFrom(crowded, { type: "sell" });
      assert.equal(first.movements.length, 100);
      assert.equal(first.hasMore, true);
      assert.equal(first.totalMovements, 102);

      const second = await historyFrom(crowded, { type: "sell", cursor: first.nextCursor });
      assert.equal(second.movements.length, 2);
      assert.equal(second.hasMore, false);
      assert.equal("nextCursor" in second, false);
      const ids = [...first.movements, ...second.movements].map(({ id }) => id);
      assert.equal(new Set(ids).size, 102);
    });
  });

  describe("configuration", () => {
    it("reports configuration problems before any request", async () => {
      const result = await handleListInvestmentTransactions(depsFor({ ok: false, problems: ["PLUGGY_CLIENT_SECRET is missing or empty."] }), {});

      assert.equal(result.isError, true);
      const first = result.content[0];
      assert.ok(first !== undefined && first.type === "text");
      assert.match(first.text, /Configuration problems:\nPLUGGY_CLIENT_SECRET is missing or empty\./u);
    });

    it("returns an empty history, not an error, when no connection is configured", async () => {
      const payload = await historyFrom({});

      assert.deepEqual(payload, { movements: [], totals: [], totalMovements: 0, hasMore: false, noHistoryFromBank: [], unavailable: [] });
    });
  });
});
