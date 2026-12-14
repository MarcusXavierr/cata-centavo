import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { derivePostedCents, partitionBillRows } from "../../src/core/bill-rows.ts";
import { isFutureCycle } from "../../src/core/bill.ts";
import { deriveInstalmentPlans } from "../../src/core/instalment-plans.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { derived } from "../fakes/transaction-builder.ts";

const MEMBERSHIP_CASES: readonly {
  readonly name: string;
  readonly openBillId: string | null;
  readonly row: DerivedTransaction;
  readonly expected: "open" | "future" | "neither";
}[] = [
  { name: "a row carrying the open bill's own id is in the open cycle",
    openBillId: "open-bill", row: derived({ billId: "open-bill", billForecastDate: null }), expected: "open" },
  { name: "a row carrying a closed bill's id is in neither bucket",
    openBillId: "open-bill", row: derived({ billId: "closed-bill" }), expected: "neither" },
  { name: "with no open bill in the list, any billed row is in neither bucket",
    openBillId: null, row: derived({ billId: "closed-bill" }), expected: "neither" },
  { name: "an unbilled row forecast to the open cycle is in the open cycle",
    openBillId: null, row: derived({ billId: null, billForecastDate: "2026-08" }), expected: "open" },
  { name: "an unbilled row forecast to a past cycle is still in the open cycle",
    openBillId: null, row: derived({ billId: null, billForecastDate: "2026-07" }), expected: "open" },
  { name: "an unbilled row forecast beyond the open cycle is future",
    openBillId: null, row: derived({ billId: null, billForecastDate: "2026-09" }), expected: "future" },
  { name: "the unassigned-cycle sentinel is future, not January of year one",
    openBillId: null, row: derived({ billId: null, billForecastDate: "0001-01" }), expected: "future" },
  { name: "an unbilled row with no forecast at all falls to the open cycle",
    openBillId: null, row: derived({ billId: null, billForecastDate: null }), expected: "open" },
];

const POSTED_CASES: readonly {
  readonly name: string;
  readonly rows: readonly DerivedTransaction[];
  readonly postedCents: number;
}[] = [
  {
    name: "a purchase increases the bill despite arriving negative",
    rows: [derived({ accountType: "CREDIT", amountCents: -12_345, categoryId: "11000000" })],
    postedCents: 12_345,
  },
  {
    name: "excludes the card bill payment regardless of the bank's wording",
    rows: [
      derived({ accountType: "CREDIT", amountCents: 10_000, categoryId: "05100000", description: "PAGAMENTO DE FATURA" }),
      derived({ accountType: "CREDIT", amountCents: 20_000, categoryId: "05100000", description: "Pagamento recebido" }),
    ],
    postedCents: 0,
  },
  {
    name: "keeps a refund inside the bill",
    rows: [derived({ accountType: "CREDIT", amountCents: 2_500, categoryId: "12000000" })],
    postedCents: -2_500,
  },
  {
    name: "excludes every self-transfer leaf, not just the card payment",
    rows: ["04000000", "04010000", "04020000", "04030000", "05100000"].map((categoryId) =>
      derived({ accountType: "CREDIT", amountCents: 1_000, categoryId, description: "Unrelated wording" })),
    postedCents: 0,
  },
  {
    name: "an empty open cycle posts zero rather than failing",
    rows: [],
    postedCents: 0,
  },
];

describe("partitionBillRows", () => {
  for (const { name, openBillId, row, expected } of MEMBERSHIP_CASES) {
    it(name, () => {
      const partition = partitionBillRows([row], "2026-08", openBillId);
      let actual: "open" | "future" | "neither" = "neither";
      if (partition.openCycleRows.includes(row)) {
        actual = "open";
      } else if (partition.futureRows.includes(row)) {
        actual = "future";
      }

      assert.equal(actual, expected);
    });
  }
});

describe("derivePostedCents", () => {
  for (const { name, rows, postedCents } of POSTED_CASES) {
    it(name, () => {
      assert.equal(derivePostedCents(rows), postedCents);
    });
  }
});

describe("the future-cycle rule", () => {
  const PARITY_CASES: readonly { readonly forecast: string | null; readonly future: boolean }[] = [
    { forecast: "0001-01", future: true },
    { forecast: "2026-09", future: true },
    { forecast: "2026-08", future: false },
    { forecast: "2026-07", future: false },
    { forecast: null, future: false },
  ];

  for (const { forecast, future } of PARITY_CASES) {
    it(`gives the bill and the plan list one answer for forecast ${String(forecast)}`, () => {
      const row = derived({
        id: "parity-3-10",
        accountType: "CREDIT",
        amountCents: -1_000,
        description: "PARITY SHOP",
        descriptionNorm: "PARITY SHOP",
        billId: null,
        billForecastDate: forecast,
        instalmentNumber: 3,
        instalmentTotal: 10,
      });
      const partitionSaysFuture = partitionBillRows([row], "2026-08", null).futureRows.includes(row);
      const { plans } = deriveInstalmentPlans({ rows: [row], bills: [], openCycle: "2026-08", today: "2026-07-30" });
      const planCannotPlace = plans[0]?.finalCycleSource === "unknown";

      assert.deepEqual(
        { partitionSaysFuture, planCannotPlace, rule: isFutureCycle(forecast, "2026-08") },
        { partitionSaysFuture: future, planCannotPlace: future, rule: future },
      );
    });
  }
});
