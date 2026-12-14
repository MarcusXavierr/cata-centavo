import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BankFailure } from "../../src/core/contracts.ts";
import {
  collectInvestmentHistory,
  compareMovements,
  filterMovements,
  flattenMovements,
  positionsWithoutHistory,
  summarizeMovements,
  type PositionedMovement,
} from "../../src/core/investment-history.ts";
import type { InvestmentHistory, InvestmentMovement } from "../../src/core/investment-movement.ts";
import { AuthError } from "../../src/pluggy/errors.ts";
import {
  fakeBank,
  investmentHistory,
  investmentMovement,
  threeConnections,
  type FakeBankOptions,
} from "../fakes/fake-bank.ts";

function toFailure(error: unknown): BankFailure {
  assert.ok(error instanceof Error);
  if (error instanceof AuthError) {
    return { kind: "auth", message: error.message };
  }
  return { kind: "unavailable", message: error.message };
}

function positioned(movement: Partial<InvestmentMovement> & { readonly id: string }, position: Partial<InvestmentHistory> = {}): PositionedMovement {
  return { movement: investmentMovement(movement.id, movement), position: investmentHistory(position.id ?? "pos-1", position) };
}

describe("collectInvestmentHistory", () => {
  const cases: readonly {
    readonly why: string;
    readonly selected: readonly string[];
    readonly histories?: FakeBankOptions["investmentHistory"];
    readonly unreachable?: FakeBankOptions["unreachable"];
    readonly expectPositions: readonly string[];
    readonly expectUnavailable: readonly { readonly connectionId: string; readonly kind: BankFailure["kind"] }[];
  }[] = [
    { why: "treats a connection with no positions as healthy", selected: ["conn-1"], histories: { "conn-1": [] }, expectPositions: [], expectUnavailable: [] },
    {
      why: "keeps the survivor's positions when another connection rejects",
      selected: ["conn-1", "conn-2"],
      histories: { "conn-1": [investmentHistory("pos-1")] },
      unreachable: { "conn-2": new AuthError("refused", 401) },
      expectPositions: ["pos-1"],
      expectUnavailable: [{ connectionId: "conn-2", kind: "auth" }],
    },
    {
      why: "names every connection that rejects",
      selected: ["conn-1", "conn-2"],
      unreachable: { "conn-1": new AuthError("refused", 401), "conn-2": new Error("down") },
      expectPositions: [],
      expectUnavailable: [{ connectionId: "conn-1", kind: "auth" }, { connectionId: "conn-2", kind: "unavailable" }],
    },
    { why: "asks nothing when no connection is selected", selected: [], expectPositions: [], expectUnavailable: [] },
  ];

  for (const c of cases) {
    it(c.why, async () => {
      let options: FakeBankOptions = { ...threeConnections() };
      if (c.histories !== undefined) {
        options = { ...options, investmentHistory: c.histories };
      }
      if (c.unreachable !== undefined) {
        options = { ...options, unreachable: c.unreachable };
      }
      const bank = fakeBank(options);

      const result = await collectInvestmentHistory(bank, c.selected, toFailure);

      assert.deepEqual(result.positions.map(({ id }) => id), c.expectPositions);
      assert.deepEqual(result.unavailable.map(({ connectionId, kind }) => ({ connectionId, kind })), c.expectUnavailable);
      assert.deepEqual(bank.calls, c.selected.map((id) => `investment-history:${id}`));
    });
  }
});

describe("flattenMovements", () => {
  it("pairs every movement with its position, skipping positions with none", () => {
    const first = investmentHistory("pos-1", { movements: [investmentMovement("m-1"), investmentMovement("m-2")] });
    const empty = investmentHistory("pos-2");
    const second = investmentHistory("pos-3", { movements: [investmentMovement("m-3")] });

    const flat = flattenMovements([first, empty, second]);

    assert.deepEqual(flat.map(({ movement, position }) => [position.id, movement.id]), [
      ["pos-1", "m-1"],
      ["pos-1", "m-2"],
      ["pos-3", "m-3"],
    ]);
  });
});

describe("filterMovements", () => {
  const movements = [
    positioned({ id: "before", date: "2026-02-28", type: "buy" }),
    positioned({ id: "first-day", date: "2026-03-01", type: "sell" }),
    positioned({ id: "inside", date: "2026-03-15", type: "buy" }),
    positioned({ id: "last-day", date: "2026-03-31", type: "tax" }),
    positioned({ id: "after", date: "2026-04-01", type: "transfer" }),
  ];

  const cases = [
    { why: "keeps everything with no filter", filter: { from: null, to: null, type: null }, expected: ["before", "first-day", "inside", "last-day", "after"] },
    { why: "includes both bounds", filter: { from: "2026-03-01", to: "2026-03-31", type: null }, expected: ["first-day", "inside", "last-day"] },
    { why: "leaves the start open", filter: { from: null, to: "2026-03-01", type: null }, expected: ["before", "first-day"] },
    { why: "leaves the end open", filter: { from: "2026-03-31", to: null, type: null }, expected: ["last-day", "after"] },
    { why: "keeps one type", filter: { from: null, to: null, type: "buy" }, expected: ["before", "inside"] },
    { why: "combines a range and a type", filter: { from: "2026-03-01", to: "2026-03-31", type: "tax" }, expected: ["last-day"] },
  ] as const;

  for (const c of cases) {
    it(c.why, () => {
      assert.deepEqual(filterMovements(movements, c.filter).map(({ movement }) => movement.id), c.expected);
    });
  }
});

describe("compareMovements", () => {
  const cases = [
    { why: "puts the later date first", left: { date: "2026-03-02", positionId: "b", id: "b" }, right: { date: "2026-03-01", positionId: "a", id: "a" }, sign: -1 },
    { why: "breaks a date tie by position id", left: { date: "2026-03-01", positionId: "a", id: "z" }, right: { date: "2026-03-01", positionId: "b", id: "a" }, sign: -1 },
    { why: "breaks a position tie by movement id", left: { date: "2026-03-01", positionId: "a", id: "b" }, right: { date: "2026-03-01", positionId: "a", id: "a" }, sign: 1 },
    { why: "calls identical keys equal", left: { date: "2026-03-01", positionId: "a", id: "a" }, right: { date: "2026-03-01", positionId: "a", id: "a" }, sign: 0 },
  ] as const;

  for (const c of cases) {
    it(c.why, () => {
      assert.equal(Math.sign(compareMovements(c.left, c.right)), c.sign);
      assert.equal(Math.sign(compareMovements(c.right, c.left)), -c.sign || 0);
    });
  }
});

describe("summarizeMovements", () => {
  it("returns no totals for no movements", () => {
    assert.deepEqual(summarizeMovements([]), []);
  });

  it("groups by currency ascending, then type in union order, summing absent fees as zero", () => {
    const usd = { id: "pos-usd", currency: "USD" };
    const totals = summarizeMovements([
      positioned({ id: "t", type: "transfer", grossCents: 100, netCents: 100 }),
      positioned({ id: "s1", type: "sell", grossCents: 1_000, netCents: 900, incomeTaxCents: 80, iofCents: 20 }),
      positioned({ id: "s2", type: "sell", grossCents: 500, netCents: 480, incomeTaxCents: 20 }),
      positioned({ id: "tax", type: "tax", grossCents: 30, netCents: 30 }),
      positioned({ id: "b", type: "buy", grossCents: 700, netCents: null }),
      positioned({ id: "u", type: "buy", grossCents: 50, netCents: 50, iofCents: 1 }, usd),
    ]);

    assert.deepEqual(totals, [
      { currency: "BRL", type: "buy", count: 1, grossCents: 700, incomeTaxCents: 0, iofCents: 0, netCents: null, netMissing: 1 },
      { currency: "BRL", type: "sell", count: 2, grossCents: 1_500, incomeTaxCents: 100, iofCents: 20, netCents: 1_380, netMissing: 0 },
      { currency: "BRL", type: "tax", count: 1, grossCents: 30, incomeTaxCents: 0, iofCents: 0, netCents: 30, netMissing: 0 },
      { currency: "BRL", type: "transfer", count: 1, grossCents: 100, incomeTaxCents: 0, iofCents: 0, netCents: 100, netMissing: 0 },
      { currency: "USD", type: "buy", count: 1, grossCents: 50, incomeTaxCents: 0, iofCents: 1, netCents: 50, netMissing: 0 },
    ]);
  });

  it("drops the net and counts the rows missing it when any row lacks one", () => {
    const totals = summarizeMovements([
      positioned({ id: "a", type: "buy", grossCents: 100, netCents: 100 }),
      positioned({ id: "b", type: "buy", grossCents: 200, netCents: null }),
      positioned({ id: "c", type: "buy", grossCents: 300, netCents: null }),
    ]);

    assert.deepEqual(totals.map(({ netCents, netMissing }) => ({ netCents, netMissing })), [{ netCents: null, netMissing: 2 }]);
  });
});

describe("positionsWithoutHistory", () => {
  it("lists only positions whose whole history is empty, by connection, name and id", () => {
    const positions = [
      investmentHistory("pos-z", { connectionId: "conn-2", name: "Alpha" }),
      investmentHistory("pos-b", { name: "Stock", withdrawn: false }),
      investmentHistory("pos-a", { name: "Stock", withdrawn: true }),
      investmentHistory("pos-c", { name: "CDB", movements: [investmentMovement("m-1")] }),
      investmentHistory("pos-d", { name: "Bond" }),
    ];

    assert.deepEqual(positionsWithoutHistory(positions).map(({ id, withdrawn }) => ({ id, withdrawn })), [
      { id: "pos-d", withdrawn: false },
      { id: "pos-a", withdrawn: true },
      { id: "pos-b", withdrawn: false },
      { id: "pos-z", withdrawn: false },
    ]);
  });
});
