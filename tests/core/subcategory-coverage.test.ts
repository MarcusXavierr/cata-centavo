import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CategoryFilterValue } from "../../src/core/contracts.ts";
import { coverageGroups, subcategoryGaps } from "../../src/core/subcategory-coverage.ts";
import { derived } from "../fakes/transaction-builder.ts";

const TODAY = "2026-06-30";

describe("coverageGroups", () => {
  const CASES: readonly {
    readonly name: string;
    readonly categories: readonly CategoryFilterValue[] | undefined;
    readonly expected: readonly string[];
  }[] = [
    { name: "a subcategory brings in its group", categories: ["19010000"], expected: ["19000000"] },
    { name: "a group named in full needs no coverage", categories: ["19010000", "19000000"], expected: [] },
    { name: "two subcategories of one group bring it in once", categories: ["19050001", "19020000"], expected: ["19000000"] },
    { name: "\"none\" is ignored", categories: ["none", "11020000"], expected: ["11000000"] },
    { name: "groups come in first-seen order", categories: ["11020000", "19010000", "11010000"], expected: ["11000000", "19000000"] },
    { name: "only groups need no coverage", categories: ["19000000", "11000000"], expected: [] },
    { name: "no filter needs no coverage", categories: undefined, expected: [] },
  ];

  for (const { name, categories, expected } of CASES) {
    it(name, () => {
      assert.deepEqual(coverageGroups(categories), expected);
    });
  }
});

describe("subcategoryGaps", () => {
  it("counts the rows of each group that have no subcategory, with their spending", () => {
    const rows = [
      derived({ id: "uber", categoryId: "19010000", amountCents: -3_000 }),
      derived({ id: "fuel", categoryId: "19000000", amountCents: -8_000 }),
      derived({ id: "toll", categoryId: "19000000", amountCents: -1_500 }),
      derived({ id: "bakery", categoryId: "11000000", amountCents: -1_200 }),
    ];

    assert.deepEqual(subcategoryGaps(rows, TODAY), [
      { category: "19000000", count: 2, spentCents: 9_500 },
      { category: "11000000", count: 1, spentCents: 1_200 },
    ]);
  });

  it("counts income, own transfers and future instalments but keeps them out of spending", () => {
    const rows = [
      derived({ id: "refund", categoryId: "19000000", amountCents: 2_000 }),
      derived({ id: "own", categoryId: null, category: "04000000", categorySrc: "override", amountCents: -9_000 }),
      derived({ id: "future", categoryId: "19000000", amountCents: -4_000, localDate: "2026-07-15" }),
      derived({ id: "fuel", categoryId: "19000000", amountCents: -1_000 }),
    ];

    assert.deepEqual(subcategoryGaps(rows, TODAY), [
      { category: "04000000", count: 1, spentCents: 0 },
      { category: "19000000", count: 3, spentCents: 1_000 },
    ]);
  });

  it("ignores rows nothing categorized", () => {
    const rows = [derived({ id: "unknown", categoryId: null, amountCents: -5_000 })];

    assert.deepEqual(subcategoryGaps(rows, TODAY), []);
  });

  it("returns nothing when every row has a subcategory", () => {
    const rows = [derived({ id: "uber", categoryId: "19010000" }), derived({ id: "ifood", categoryId: "11020000" })];

    assert.deepEqual(subcategoryGaps(rows, TODAY), []);
  });
});
