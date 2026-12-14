import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { deriveBillCommitment, partitionBillRows } from "../../src/core/bill-rows.ts";
import type { Bill } from "../../src/core/bill.ts";
import { impliedInstalmentCents } from "../../src/core/instalment-commitment.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { bill } from "../fakes/bill-builder.ts";
import { derived } from "../fakes/transaction-builder.ts";
import { annualFeeCard } from "../fixtures/annual-fee-card.ts";
import { bulkPostingCard } from "../fixtures/bulk-posting-card.ts";
import { materializingCard } from "../fixtures/materializing-card.ts";
import { onePerBillCard } from "../fixtures/one-per-bill-card.ts";
import { repeatedPlanCard } from "../fixtures/repeated-plan-card.ts";

const OPEN_CYCLE = "2026-08";
const TODAY = "2026-07-30";
const CLOSED_BILL = bill({ id: "closed-bill", closingDate: "2026-07-08", dueDate: "2026-07-15" });

function instalment(overrides: Partial<DerivedTransaction> & {
  readonly id: string;
  readonly description: string;
  readonly instalmentNumber: number;
  readonly instalmentTotal: number;
}): DerivedTransaction {
  return derived({
    accountType: "CREDIT",
    accountSubtype: "CREDIT_CARD",
    localDate: "2026-07-20",
    amountCents: -1_000,
    descriptionNorm: overrides.description,
    billId: null,
    billForecastDate: OPEN_CYCLE,
    purchaseDate: null,
    ...overrides,
  });
}

const IMPLIED_CASES: readonly {
  readonly name: string;
  readonly rows: readonly DerivedTransaction[];
  readonly bills: readonly Bill[];
  readonly openCycle: string;
  readonly impliedCents: number;
}[] = [
  {
    name: "counts a plan posted as five rows in one cycle once, not five times",
    rows: bulkPostingCard.rows,
    bills: bulkPostingCard.bills,
    openCycle: OPEN_CYCLE,
    impliedCents: 9_000,
  },
  {
    name: "counts every position above the open-cycle one when the earlier positions were never cached",
    rows: materializingCard.rows,
    bills: materializingCard.bills,
    openCycle: OPEN_CYCLE,
    impliedCents: 4_000,
  },
  {
    name: "counts a one-per-bill plan from the open-cycle row's own position",
    rows: onePerBillCard.rows.filter((row) => row.id === "one-per-bill-open"),
    bills: onePerBillCard.bills,
    openCycle: OPEN_CYCLE,
    impliedCents: 2_000,
  },
  {
    name: "counts a position already materialized on a later cycle once, at its published amount",
    rows: onePerBillCard.rows.filter((row) => row.id === "one-per-bill-open" || row.id === "one-per-bill-sentinel"),
    bills: onePerBillCard.bills,
    openCycle: OPEN_CYCLE,
    impliedCents: 2_000,
  },
  {
    name: "implies nothing for an annual fee whose counter restarted",
    rows: annualFeeCard.rows,
    bills: annualFeeCard.bills,
    openCycle: "2026-07",
    impliedCents: 0,
  },
  {
    name: "implies nothing for a membership that went from 12/12 back to 1/12",
    rows: [
      instalment({ id: "pass-12", description: "MEMBER PASS", amountCents: -500, localDate: "2026-06-20", billId: "closed-bill", instalmentNumber: 12, instalmentTotal: 12 }),
      instalment({ id: "pass-1", description: "MEMBER PASS", amountCents: -500, instalmentNumber: 1, instalmentTotal: 12 }),
    ],
    bills: [CLOSED_BILL],
    openCycle: OPEN_CYCLE,
    impliedCents: 0,
  },
  {
    name: "treats a counter restarting above 1 as a new purchase, not a renewal",
    rows: [
      instalment({ id: "music-12", description: "CLOUD MUSIC BR", localDate: "2026-06-20", billId: "closed-bill", instalmentNumber: 12, instalmentTotal: 12 }),
      instalment({ id: "music-8", description: "CLOUD MUSIC BR", instalmentNumber: 8, instalmentTotal: 12 }),
    ],
    bills: [CLOSED_BILL],
    openCycle: OPEN_CYCLE,
    impliedCents: 4_000,
  },
  {
    name: "still owes a second purchase from a merchant whose first purchase completed",
    rows: repeatedPlanCard.rows,
    bills: repeatedPlanCard.bills,
    openCycle: OPEN_CYCLE,
    impliedCents: 3_945,
  },
  {
    name: "counts nine instalments of an unbilled 1/10 purchase",
    rows: [instalment({ id: "amazon-1", description: "AMAZON", purchaseDate: "2026-07-20T10:00:00.000Z", instalmentNumber: 1, instalmentTotal: 10 })],
    bills: [CLOSED_BILL],
    openCycle: OPEN_CYCLE,
    impliedCents: 9_000,
  },
  {
    name: "skips a position a credit reversed",
    rows: [
      instalment({ id: "desk-1", description: "OFFICE DESK", purchaseDate: "2026-07-20T10:00:00.000Z", instalmentNumber: 1, instalmentTotal: 4, amountCents: -2_500 }),
      instalment({ id: "desk-3", description: "OFFICE DESK", purchaseDate: "2026-07-20T10:00:00.000Z", instalmentNumber: 3, instalmentTotal: 4, amountCents: -2_500 }),
      instalment({ id: "desk-3-credit", description: "OFFICE DESK", purchaseDate: "2026-07-21T01:01:01.000Z", instalmentNumber: 3, instalmentTotal: 4, amountCents: 2_500 }),
    ],
    bills: [CLOSED_BILL],
    openCycle: OPEN_CYCLE,
    impliedCents: 5_000,
  },
  {
    name: "implies nothing for a plan with no position on the open cycle",
    rows: [instalment({ id: "old-2", description: "OLD SHOP", billId: "closed-bill", instalmentNumber: 2, instalmentTotal: 6 })],
    bills: [CLOSED_BILL],
    openCycle: OPEN_CYCLE,
    impliedCents: 0,
  },
  {
    name: "implies nothing on a card with no instalments",
    rows: [derived({ accountType: "CREDIT", amountCents: -3_000 })],
    bills: [CLOSED_BILL],
    openCycle: OPEN_CYCLE,
    impliedCents: 0,
  },
];

describe("impliedInstalmentCents", () => {
  for (const { name, rows, bills, openCycle, impliedCents } of IMPLIED_CASES) {
    it(name, () => {
      assert.equal(impliedInstalmentCents({ rows, bills, openCycle, today: TODAY }), impliedCents);
    });
  }

  it("counts from the lowest open-cycle position when two of a plan's positions share the cycle", () => {
    const rows = [3, 5].map((instalmentNumber) => instalment({
      id: `lamp-${instalmentNumber}`,
      description: "DESK LAMP",
      purchaseDate: "2026-07-20T10:00:00.000Z",
      instalmentNumber,
      instalmentTotal: 6,
      amountCents: -1_000 - instalmentNumber,
    }));

    // Positions 4 and 6 at the anchor (position 5's amount), 5 at its published amount.
    assert.equal(impliedInstalmentCents({ rows, bills: [CLOSED_BILL], openCycle: OPEN_CYCLE, today: TODAY }), 3 * 1_005);
  });

  it("reads a second purchase without purchase instants as a renewal (documented limitation, ADR 0009)", () => {
    const rows = [
      ...[1, 2, 3].map((instalmentNumber) => instalment({
        id: `studio-first-${instalmentNumber}`,
        description: "STUDIO DESK",
        localDate: `2026-0${instalmentNumber + 3}-20`,
        billId: "closed-bill",
        instalmentNumber,
        instalmentTotal: 3,
      })),
      instalment({ id: "studio-second-1", description: "STUDIO DESK", instalmentNumber: 1, instalmentTotal: 3 }),
    ];

    assert.equal(impliedInstalmentCents({ rows, bills: [CLOSED_BILL], openCycle: OPEN_CYCLE, today: TODAY }), 0);
  });
});

/** The bill's future figure: rows already on later cycles against what the open cycle implies. */
function billFigures(rows: readonly DerivedTransaction[], bills: readonly Bill[], utilizationCents: number) {
  const partition = partitionBillRows(rows, OPEN_CYCLE, null);
  const impliedCents = impliedInstalmentCents({ rows, bills, openCycle: OPEN_CYCLE, today: TODAY });
  return deriveBillCommitment(partition, utilizationCents, impliedCents);
}

const FIGURE_CASES: readonly {
  readonly name: string;
  readonly rows: readonly DerivedTransaction[];
  readonly bills: readonly Bill[];
  readonly materializedCents: number;
  readonly impliedCents: number;
  readonly futureCents: number;
}[] = [
  {
    name: "a fully materialized plan is counted from its future rows",
    rows: materializingCard.rows,
    bills: materializingCard.bills,
    materializedCents: 4_000,
    impliedCents: 4_000,
    futureCents: 4_000,
  },
  {
    name: "a one-per-bill plan is counted from the open-cycle row's own position",
    rows: onePerBillCard.rows.filter((row) => row.id === "one-per-bill-open"),
    bills: onePerBillCard.bills,
    materializedCents: 0,
    impliedCents: 2_000,
    futureCents: 2_000,
  },
  {
    name: "a plan that is both materialized and open-cycle is counted once, not twice",
    rows: onePerBillCard.rows.filter((row) => row.id === "one-per-bill-open" || row.id === "one-per-bill-sentinel"),
    bills: onePerBillCard.bills,
    materializedCents: 2_000,
    impliedCents: 2_000,
    futureCents: 2_000,
  },
  {
    name: "a card with no instalments at all has no future",
    rows: [derived({ accountType: "CREDIT", amountCents: -3_000 })],
    bills: [],
    materializedCents: 0,
    impliedCents: 0,
    futureCents: 0,
  },
  {
    name: "a bulk-posted plan subtracts its implied tail once",
    rows: bulkPostingCard.rows,
    bills: bulkPostingCard.bills,
    materializedCents: 0,
    impliedCents: 9_000,
    futureCents: 9_000,
  },
];

describe("deriveBillCommitment over plan identity", () => {
  for (const { name, rows, bills, materializedCents, impliedCents, futureCents } of FIGURE_CASES) {
    it(name, () => {
      assert.deepEqual(billFigures(rows, bills, 10_000), {
        materializedCents,
        impliedCents,
        futureCents,
        committedCents: 10_000 - futureCents,
      });
    });
  }

  it("reports a negative committed rather than clamping it to zero", () => {
    const sentinelRow = onePerBillCard.rows.filter((row) => row.id === "one-per-bill-sentinel");

    assert.equal(billFigures(sentinelRow, onePerBillCard.bills, 1_000).committedCents, -1_000);
  });
});
