import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BankFailure } from "../../src/core/contracts.ts";
import { collectLoans, isSettled, sortLoans, summarizeLoans } from "../../src/core/loans.ts";
import { AuthError } from "../../src/pluggy/errors.ts";
import { fakeBank, loanContract, threeConnections, type FakeBankOptions } from "../fakes/fake-bank.ts";

function toFailure(error: unknown): BankFailure {
  assert.ok(error instanceof Error);
  if (error instanceof AuthError) {
    return { kind: "auth", message: error.message };
  }
  return { kind: "unavailable", message: error.message };
}

describe("collectLoans", () => {
  const cases: readonly {
    readonly why: string;
    readonly selected: readonly string[];
    readonly loans?: FakeBankOptions["loans"];
    readonly unreachable?: FakeBankOptions["unreachable"];
    readonly expectContracts: readonly string[];
    readonly expectUnavailable: readonly { readonly connectionId: string; readonly kind: BankFailure["kind"] }[];
  }[] = [
    { why: "treats a connection with no contracts as healthy", selected: ["conn-1"], loans: { "conn-1": [] }, expectContracts: [], expectUnavailable: [] },
    {
      why: "keeps the survivor's contracts when another connection rejects",
      selected: ["conn-1", "conn-2"],
      loans: { "conn-1": [loanContract("loan-1")] },
      unreachable: { "conn-2": new AuthError("refused", 401) },
      expectContracts: ["loan-1"],
      expectUnavailable: [{ connectionId: "conn-2", kind: "auth" }],
    },
    {
      why: "names every connection that rejects",
      selected: ["conn-1", "conn-2"],
      unreachable: { "conn-1": new AuthError("refused", 401), "conn-2": new Error("down") },
      expectContracts: [],
      expectUnavailable: [{ connectionId: "conn-1", kind: "auth" }, { connectionId: "conn-2", kind: "unavailable" }],
    },
    { why: "asks nothing when no connection is selected", selected: [], expectContracts: [], expectUnavailable: [] },
  ];

  for (const c of cases) {
    it(c.why, async () => {
      let options: FakeBankOptions = { ...threeConnections() };
      if (c.loans !== undefined) {
        options = { ...options, loans: c.loans };
      }
      if (c.unreachable !== undefined) {
        options = { ...options, unreachable: c.unreachable };
      }
      const bank = fakeBank(options);

      const result = await collectLoans(bank, c.selected, toFailure);

      assert.deepEqual(result.contracts.map(({ id }) => id), c.expectContracts);
      assert.deepEqual(result.unavailable.map(({ connectionId, kind }) => ({ connectionId, kind })), c.expectUnavailable);
      assert.deepEqual(bank.calls, c.selected.map((id) => `loans:${id}`));
    });
  }
});

describe("isSettled", () => {
  const cases = [
    { why: "a zero balance with nothing due or overdue", outstandingCents: 0, remaining: 0, overdue: 0, expected: true },
    { why: "an unknown balance", outstandingCents: null, remaining: 0, overdue: 0, expected: false },
    { why: "a balance still owed", outstandingCents: 1, remaining: 0, overdue: 0, expected: false },
    { why: "instalments still due", outstandingCents: 0, remaining: 1, overdue: 0, expected: false },
    { why: "instalments overdue", outstandingCents: 0, remaining: 0, overdue: 1, expected: false },
  ] as const;

  for (const { why, outstandingCents, remaining, overdue, expected } of cases) {
    it(`is ${expected} for ${why}`, () => {
      const contract = loanContract("loan", { outstandingCents, instalments: { total: 3, paid: 3, remaining, overdue } });

      assert.equal(isSettled(contract), expected);
    });
  }
});

describe("sortLoans", () => {
  it("orders by contract end date, then id, without mutating the input", () => {
    const contracts = [
      loanContract("b", { contractDueDate: "2027-01-01" }),
      loanContract("c", { contractDueDate: "2026-05-01" }),
      loanContract("a", { contractDueDate: "2027-01-01" }),
    ];

    assert.deepEqual(sortLoans(contracts).map(({ id }) => id), ["c", "a", "b"]);
    assert.deepEqual(contracts.map(({ id }) => id), ["b", "c", "a"]);
  });

  it("breaks a tie on the end date by id whatever the input order", () => {
    const first = loanContract("a", { contractDueDate: "2027-01-01" });
    const second = loanContract("b", { contractDueDate: "2027-01-01" });

    assert.deepEqual(sortLoans([first, second]).map(({ id }) => id), ["a", "b"]);
    assert.deepEqual(sortLoans([second, first]).map(({ id }) => id), ["a", "b"]);
  });
});

describe("summarizeLoans", () => {
  it("sums outstanding balances per currency, ascending, skipping unknown balances", () => {
    const contracts = [
      loanContract("usd", { currency: "USD", outstandingCents: 500 }),
      loanContract("brl-a", { currency: "BRL", outstandingCents: 12_345 }),
      loanContract("brl-unknown", { currency: "BRL", outstandingCents: null }),
      loanContract("brl-b", { currency: "BRL", outstandingCents: 655 }),
    ];

    assert.deepEqual(summarizeLoans(contracts), [
      { currency: "BRL", outstandingCents: 13_000 },
      { currency: "USD", outstandingCents: 500 },
    ]);
  });

  it("reports no currency for a currency whose every balance is unknown", () => {
    assert.deepEqual(summarizeLoans([loanContract("x", { outstandingCents: null })]), []);
  });
});
