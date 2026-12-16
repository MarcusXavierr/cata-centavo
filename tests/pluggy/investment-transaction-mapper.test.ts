import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ResponseShapeError } from "../../src/pluggy/errors.ts";
import { toInvestmentHistory, toInvestmentMovement } from "../../src/pluggy/investment-transaction-mapper.ts";
import { INVESTMENT_TRANSACTION } from "../../src/pluggy/investment-transaction-wire.ts";
import { INVESTMENT } from "../../src/pluggy/wire.ts";
import { connection } from "../fakes/fake-bank.ts";
import { HELD_CDB, HELD_CDB_SELL, movementRow, WITHDRAWN_CDB } from "../fakes/pluggy-investments.ts";

function movementOf(overrides: Readonly<Record<string, unknown>>): ReturnType<typeof toInvestmentMovement> {
  return toInvestmentMovement(INVESTMENT_TRANSACTION.parse(movementRow(HELD_CDB_SELL, overrides)));
}

function expenses(incomeTax: number | null, iof: number | null): Readonly<Record<string, unknown>> {
  return { expenses: { incomeTax, iof } };
}

describe("toInvestmentMovement", () => {
  const types = [
    { wire: "BUY", expected: "buy" },
    { wire: "SELL", expected: "sell" },
    { wire: "TAX", expected: "tax" },
    { wire: "TRANSFER", expected: "transfer" },
  ] as const;

  for (const { wire, expected } of types) {
    it(`maps ${wire} to ${expected}`, () => {
      assert.equal(movementOf({ type: wire }).type, expected);
    });
  }

  for (const wire of ["INTEREST", "AMORTIZATION", "buy", "constructor", "toString", null]) {
    it(`rejects the type ${String(wire)}, naming it`, () => {
      assert.throws(() => movementOf({ type: wire }), (error: unknown) => {
        assert.ok(error instanceof ResponseShapeError);
        assert.equal(error.message, `Pluggy returned an unrecognised investment transaction type: ${String(wire)}`);
        return true;
      });
    });
  }

  const fees = [
    { name: "a positive fee is kept", wire: expenses(51.5, 0.25), incomeTaxCents: 5150, iofCents: 25 },
    { name: "a zero fee is no fee", wire: expenses(0, 0), incomeTaxCents: null, iofCents: null },
    { name: "a null fee is no fee", wire: expenses(null, null), incomeTaxCents: null, iofCents: null },
    { name: "null expenses carry no fee", wire: { expenses: null }, incomeTaxCents: null, iofCents: null },
  ] as const;

  for (const fee of fees) {
    it(fee.name, () => {
      const movement = movementOf(fee.wire);

      assert.deepEqual({ incomeTaxCents: movement.incomeTaxCents, iofCents: movement.iofCents }, {
        incomeTaxCents: fee.incomeTaxCents,
        iofCents: fee.iofCents,
      });
    });
  }

  it("maps amount to gross and netAmount to net, in cents, with the calendar day and description", () => {
    assert.deepEqual(movementOf({ amount: 1000, netAmount: 948.5, date: "2026-03-05T03:00:00.000Z", description: "Redemption" }), {
      id: HELD_CDB_SELL.id,
      date: "2026-03-05",
      type: "sell",
      grossCents: 100_000,
      netCents: 94_850,
      incomeTaxCents: 5150,
      iofCents: null,
      description: "Redemption",
    });
  });

  it("keeps an unreported net unknown, never zero or derived", () => {
    assert.equal(movementOf({ netAmount: null }).netCents, null);
  });

  it("rejects a movement whose date is not a date", () => {
    assert.throws(() => movementOf({ date: "not a date" }), (error: unknown) => {
      assert.ok(error instanceof ResponseShapeError);
      assert.match(error.message, /invalid investment transaction date: not a date/u);
      return true;
    });
  });
});

describe("toInvestmentHistory", () => {
  it("names the position on its connection, with its movements", () => {
    const history = toInvestmentHistory(INVESTMENT.parse(HELD_CDB), connection("conn-1"), [INVESTMENT_TRANSACTION.parse(HELD_CDB_SELL)]);

    assert.deepEqual({ ...history, movements: history.movements.map(({ id }) => id) }, {
      id: HELD_CDB.id,
      connectionId: "conn-1",
      institution: "Nubank",
      name: "CDB Bank A 2028",
      type: "FIXED_INCOME",
      subtype: "CDB",
      currency: "BRL",
      withdrawn: false,
      movements: [HELD_CDB_SELL.id],
    });
  });

  const withdrawn = [
    { name: "a total withdrawal with nothing left", overrides: {}, expected: true },
    { name: "a total withdrawal with a balance left", overrides: { balance: 10 }, expected: false },
    { name: "a total withdrawal with an amount left", overrides: { amount: 10 }, expected: false },
    { name: "an active position at zero", overrides: { status: "ACTIVE" }, expected: false },
  ] as const;

  for (const c of withdrawn) {
    it(`flags withdrawn for ${c.name}: ${c.expected}`, () => {
      const position = INVESTMENT.parse({ ...WITHDRAWN_CDB, ...c.overrides });

      assert.equal(toInvestmentHistory(position, connection("conn-1"), []).withdrawn, c.expected);
    });
  }

  it("keeps a missing subtype null", () => {
    const position = INVESTMENT.parse({ ...HELD_CDB, subtype: null });

    assert.equal(toInvestmentHistory(position, connection("conn-1"), []).subtype, null);
  });
});
