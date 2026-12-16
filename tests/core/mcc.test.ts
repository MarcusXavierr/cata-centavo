import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { CATEGORIES, isCategoryId } from "../../src/core/category.ts";
import { MCC_CATEGORIES, categoryForMcc, descendByMajority } from "../../src/core/mcc.ts";
import { topCategoryOf } from "../../src/core/taxonomy.ts";

/** The recon run this table was derived from — see the module docblock. */
const DERIVATION = { codes: 87, transactions: 1123 };

const KNOWN = [
  { mcc: 4121, category: CATEGORIES.transportation.id },
  { mcc: 5411, category: CATEGORIES.groceries.id },
  { mcc: 5814, category: CATEGORIES.foodAndDrinks.id },
  { mcc: 5968, category: CATEGORIES.shopping.id },
  { mcc: 4722, category: CATEGORIES.travel.id },
];

/** Codes the recon run never saw, plus the shapes an unmapped lookup can arrive as. */
const UNMAPPED = [0, 1, 4900, 5817, 5960, 6011, 7995, 9999, 99999, -5814, 5814.5];

describe("the MCC table", () => {
  it("covers the codes the recon run actually saw", () => {
    assert.equal(MCC_CATEGORIES.length, DERIVATION.codes);
  });

  it("lists every code once", () => {
    const codes = MCC_CATEGORIES.map((entry) => entry.mcc);
    assert.equal(new Set(codes).size, codes.length);
  });

  it("maps only into the closed category list", () => {
    for (const entry of MCC_CATEGORIES) {
      assert.equal(isCategoryId(entry.category), true, `MCC ${entry.mcc} maps outside the closed list`);
    }
  });

  it("carries ISO 18245 codes", () => {
    for (const entry of MCC_CATEGORIES) {
      assert.equal(Number.isInteger(entry.mcc), true, `MCC ${entry.mcc} is not an integer`);
      assert.match(String(entry.mcc), /^\d{3,4}$/, `MCC ${entry.mcc} is not a 3-or-4-digit code`);
    }
  });

  it("keeps the evidence behind every mapping", () => {
    for (const entry of MCC_CATEGORIES) {
      assert.equal(Number.isInteger(entry.samples), true, `MCC ${entry.mcc}: samples is not an integer`);
      assert.equal(Number.isInteger(entry.agreeing), true, `MCC ${entry.mcc}: agreeing is not an integer`);
      assert.ok(entry.agreeing >= 1, `MCC ${entry.mcc}: no transaction backs the mapping`);
      assert.ok(entry.agreeing <= entry.samples, `MCC ${entry.mcc}: more agreement than evidence`);
    }
  });

  it("adds up to the sample the recon run reported", () => {
    const samples = MCC_CATEGORIES.reduce((total, entry) => total + entry.samples, 0);
    assert.equal(samples, DERIVATION.transactions);
  });

  it("keeps 5968 as the weakest mapping, a plurality rather than a majority", () => {
    const weakest = [...MCC_CATEGORIES].sort((a, b) => a.agreeing / a.samples - b.agreeing / b.samples)[0];

    assert.ok(weakest);
    assert.equal(weakest.mcc, 5968);
    assert.equal(weakest.agreeing, 12);
    assert.equal(weakest.samples, 25);
  });

  it("is sorted by code, so a reviewer can find a row", () => {
    const codes = MCC_CATEGORIES.map((entry) => entry.mcc);
    assert.deepEqual(codes, [...codes].sort((a, b) => a - b));
  });
});

describe("categoryForMcc", () => {
  for (const expected of KNOWN) {
    it(`maps ${expected.mcc} to ${expected.category}`, () => {
      assert.equal(categoryForMcc(expected.mcc), expected.category);
    });
  }

  for (const mcc of UNMAPPED) {
    it(`reports absence for the unmapped code ${mcc}`, () => {
      assert.equal(categoryForMcc(mcc), undefined);
    });
  }

  it("answers for every code in the table", () => {
    for (const entry of MCC_CATEGORIES) {
      assert.equal(categoryForMcc(entry.mcc), entry.category, `MCC ${entry.mcc} does not resolve to its own row`);
    }
  });
});

function pairs(counts: Readonly<Record<string, number>>): ReadonlyMap<string, number> {
  return new Map(Object.entries(counts));
}

describe("descendByMajority", () => {
  const CASES: readonly {
    readonly name: string;
    readonly counts: Readonly<Record<string, number>>;
    readonly expected: { readonly subcategory: string; readonly agreeing: number } | null;
  }[] = [
    { name: "a unanimous child wins", counts: { "19010000": 192 }, expected: { subcategory: "19010000", agreeing: 192 } },
    { name: "a tie is not a majority", counts: { "19010000": 5, "19020000": 5 }, expected: null },
    { name: "rows left at the group count against the child", counts: { "19010000": 6, "19000000": 4 }, expected: { subcategory: "19010000", agreeing: 6 } },
    { name: "exactly half is not a majority", counts: { "19010000": 5, "19000000": 5 }, expected: null },
    { name: "the walk goes down to the third level", counts: { "19050001": 7, "19050002": 1 }, expected: { subcategory: "19050001", agreeing: 7 } },
    { name: "the walk stops where no child holds a majority", counts: { "19050001": 3, "19050002": 3, "19010000": 1 }, expected: { subcategory: "19050000", agreeing: 6 } },
    { name: "pairs from another group are ignored", counts: { "19010000": 3, "11020000": 50 }, expected: { subcategory: "19010000", agreeing: 3 } },
    { name: "rows only at the group never descend", counts: { "19000000": 9 }, expected: null },
    { name: "no samples never descend", counts: {}, expected: null },
  ];

  for (const { name, counts, expected } of CASES) {
    it(name, () => {
      assert.deepEqual(descendByMajority(CATEGORIES.transportation.id, pairs(counts)), expected);
    });
  }

  it("ignores an id the tree does not know", () => {
    assert.deepEqual(descendByMajority(CATEGORIES.transportation.id, pairs({ "19010000": 2, "77770000": 5 })), { subcategory: "19010000", agreeing: 2 });
  });
});

/** The probe's committed pair counts: `{ mcc: { categoryId: count } }`, nothing else. */
const COMMITTED_PAIRS = JSON.parse(
  readFileSync(new URL("../../docs/research/2026-12-15-mcc-category-pairs.json", import.meta.url), "utf8"),
) as Readonly<Record<string, Readonly<Record<string, number>>>>;

describe("the MCC table's subcategories", () => {
  it("are exactly what the strict-majority rule derives from the committed pair counts", () => {
    for (const entry of MCC_CATEGORIES) {
      const descent = descendByMajority(entry.category, pairs(COMMITTED_PAIRS[String(entry.mcc)] ?? {}));
      assert.deepEqual(
        { subcategory: entry.subcategory ?? null, agreeing: entry.subcategoryAgreeing ?? null },
        { subcategory: descent?.subcategory ?? null, agreeing: descent?.agreeing ?? null },
        `MCC ${entry.mcc} drifted from the committed evidence`,
      );
    }
  });

  it("never move a code out of its group", () => {
    for (const entry of MCC_CATEGORIES) {
      if (entry.subcategory !== undefined) {
        assert.equal(topCategoryOf(entry.subcategory), entry.category, `MCC ${entry.mcc} descends outside its group`);
      }
    }
  });

  it("send a ride-hailing code to Taxi and ride-hailing", () => {
    assert.equal(MCC_CATEGORIES.find((entry) => entry.mcc === 4121)?.subcategory, "19010000");
  });

  it("hold only digit keys and integer counts in the committed evidence", () => {
    for (const [mcc, byCategory] of Object.entries(COMMITTED_PAIRS)) {
      assert.match(mcc, /^\d+$/u);
      for (const [categoryId, count] of Object.entries(byCategory)) {
        assert.match(categoryId, /^\d+$/u);
        assert.equal(Number.isInteger(count), true);
      }
    }
  });
});
