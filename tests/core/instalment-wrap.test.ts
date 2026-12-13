import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { wrappedInstalmentRowIds } from "../../src/core/instalment-wrap.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { annualFeeCard } from "../fixtures/annual-fee-card.ts";
import { derived } from "../fakes/transaction-builder.ts";

const RESTARTED_IDS = ["annual-fee-1", "annual-fee-2", "annual-fee-3", "annual-fee-4", "annual-fee-5"];

function counterRow(accountId: string, localDate: string, number: number | null): DerivedTransaction {
  let instalmentTotal: number | null = null;
  if (number !== null) {
    instalmentTotal = 2;
  }
  return derived({
    id: `${accountId}-${localDate}-${number}`,
    accountId,
    localDate,
    description: "PLANO",
    instalmentNumber: number,
    instalmentTotal,
  });
}

function wrappedOf(rows: readonly DerivedTransaction[]): readonly string[] {
  return [...wrappedInstalmentRowIds(rows)].sort();
}

describe("wrappedInstalmentRowIds", () => {
  const orders = [
    { name: "oldest first", rows: [...annualFeeCard.rows] },
    { name: "newest first", rows: [...annualFeeCard.rows].reverse() },
  ];
  for (const { name, rows } of orders) {
    it(`flags only the rows after the counter restarted, reading ${name}`, () => {
      assert.deepEqual([...wrappedInstalmentRowIds(rows)].sort(), RESTARTED_IDS);
    });
  }

  it("does not let a completed counter on one account wrap the same description on another", () => {
    const rows = [
      counterRow("card-a", "2026-01-10", 1),
      counterRow("card-a", "2026-02-10", 2),
      counterRow("card-b", "2026-03-10", 1),
    ];

    assert.deepEqual([...wrappedInstalmentRowIds(rows)], []);
  });

  const twice = [
    counterRow("card-a", "2026-01-10", 1),
    counterRow("card-a", "2026-02-10", 2),
    counterRow("card-a", "2026-03-10", 1),
    counterRow("card-a", "2026-04-10", 2),
    counterRow("card-a", "2026-05-10", 1),
  ];
  for (const { name, rows } of [{ name: "oldest first", rows: twice }, { name: "newest first", rows: [...twice].reverse() }]) {
    it(`wraps from the first completion when a counter completed twice, reading ${name}`, () => {
      assert.deepEqual(wrappedOf(rows), ["card-a-2026-03-10-1", "card-a-2026-04-10-2", "card-a-2026-05-10-1"]);
    });
  }

  it("does not wrap a counter that restarts on the day the previous one completed", () => {
    const rows = [counterRow("card-a", "2026-01-10", 1), counterRow("card-a", "2026-02-10", 2), counterRow("card-a", "2026-02-10", 1)];
    assert.deepEqual(wrappedOf(rows), []);
  });

  it("does not treat a plain charge as a completed counter", () => {
    const rows = [counterRow("card-a", "2026-01-10", null), counterRow("card-a", "2026-02-10", 1)];
    assert.deepEqual(wrappedOf(rows), []);
  });
});
