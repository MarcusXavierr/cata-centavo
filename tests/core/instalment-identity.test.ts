import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { identifyPlans, perpetualCounterRowIds } from "../../src/core/instalment-identity.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { derived } from "../fakes/transaction-builder.ts";

/** A monthly counter on one card with no purchase instant, so only segmentation can group it. */
function counterRows(prefix: string, counters: readonly number[], startMonth: number, amountCents = -5_500): readonly DerivedTransaction[] {
  return counters.map((number, index) => {
    const absolute = startMonth + index;
    const year = 2024 + Math.floor((absolute - 1) / 12);
    const month = ((absolute - 1) % 12) + 1;
    return derived({
      id: `${prefix}-${index}`,
      accountType: "CREDIT",
      localDate: `${year}-${String(month).padStart(2, "0")}-08`,
      amountCents,
      description: "ANNUAL FEE",
      descriptionNorm: "ANNUAL FEE",
      instalmentNumber: number,
      instalmentTotal: 12,
      purchaseDate: null,
    });
  });
}

function range(from: number, to: number): readonly number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

describe("identifyPlans", () => {
  it("marks a run renewed when the next run restarts at 1 after it completed", () => {
    const rows = [
      ...counterRows("first", range(6, 12), 1),
      ...counterRows("second", range(1, 12), 8),
      ...counterRows("third", range(1, 5), 20),
    ];

    const { groups } = identifyPlans(rows);

    assert.deepEqual(
      groups.map(({ group, renewal, renewed }) => ({ first: group[0].number, size: group.length, renewal, renewed })),
      [
        { first: 6, size: 7, renewal: false, renewed: true },
        { first: 1, size: 12, renewal: true, renewed: true },
        { first: 1, size: 5, renewal: true, renewed: false },
      ],
    );
  });

  it("does not mark a run renewed when it never reached its last instalment", () => {
    const rows = [...counterRows("partial", range(3, 7), 1), ...counterRows("next", range(1, 12), 6)];

    const { groups } = identifyPlans(rows);

    assert.deepEqual(groups.map(({ renewal, renewed }) => ({ renewal, renewed })), [
      { renewal: false, renewed: false },
      { renewal: false, renewed: false },
    ]);
  });

  it("never marks a purchase grouped by its instant as a renewal", () => {
    const rows = [1, 2].map((number) => derived({
      id: `instant-${number}`,
      accountType: "CREDIT",
      localDate: "2026-07-08",
      amountCents: -1_000,
      description: "BULK SHOP",
      descriptionNorm: "BULK SHOP",
      instalmentNumber: number,
      instalmentTotal: 2,
      purchaseDate: "2026-07-08T10:00:00.000Z",
    }));

    const { groups } = identifyPlans(rows);

    assert.deepEqual(groups.map(({ group, renewal, renewed }) => ({ size: group.length, renewal, renewed })), [
      { size: 2, renewal: false, renewed: false },
    ]);
  });
});

describe("perpetualCounterRowIds", () => {
  it("returns every row of a counter that restarted, including the run before the restart", () => {
    const rows = [
      ...counterRows("first", range(6, 12), 1),
      ...counterRows("second", range(1, 12), 8),
      ...counterRows("third", range(1, 5), 20),
    ];

    assert.deepEqual(perpetualCounterRowIds(rows), new Set(rows.map(({ id }) => id)));
  });

  it("returns nothing for a run that stopped short of its total before the next one began", () => {
    const rows = [...counterRows("partial", range(3, 7), 1), ...counterRows("next", range(1, 12), 6)];

    assert.equal(perpetualCounterRowIds(rows).size, 0);
  });

  it("counts debit rows only, never a credit carrying the same counter", () => {
    const debits = [...counterRows("completed", [12], 1), ...counterRows("restarted", [1], 2)];
    const credit = counterRows("credit", [1], 2, 5_500);

    assert.deepEqual(perpetualCounterRowIds([...debits, ...credit]), new Set(debits.map(({ id }) => id)));
  });
});
