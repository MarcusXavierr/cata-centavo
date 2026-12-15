import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { countGapsField, spentGapsField, subcategoryField, subcategoryLabel } from "../../../src/mcp/tools/category-format.ts";

describe("subcategoryLabel", () => {
  const CASES: readonly { readonly key: string | null; readonly label: string }[] = [
    { key: "19010000", label: "Táxi e transporte privado urbano" },
    { key: "19050001", label: "Postos de gasolina" },
    { key: "19000000", label: "Transporte (sem subcategoria)" },
    { key: null, label: "Uncategorized" },
  ];

  for (const { key, label } of CASES) {
    it(`labels ${String(key)} as ${label}`, () => {
      assert.equal(subcategoryLabel({ key }), label);
    });
  }

  it("refuses a key that is not in the tree rather than inventing a label", () => {
    assert.throws(() => subcategoryLabel({ key: "77770000" }), /subcategory 77770000 is not in the category tree/u);
  });
});

describe("the subcategory fields", () => {
  it("leaves no subcategory as null, for prune() to drop", () => {
    assert.equal(subcategoryField(null), null);
  });

  it("serializes a gap with its money for the totals tools and without it for the list", () => {
    const gaps = [{ category: "19000000" as const, count: 2, spentCents: 9_050 }];

    assert.deepEqual(spentGapsField(gaps), [{ category: "19000000", label: "Transporte", count: 2, spent: "90.50" }]);
    assert.deepEqual(countGapsField(gaps), [{ category: "19000000", label: "Transporte", count: 2 }]);
    assert.equal(spentGapsField(null), null);
    assert.equal(countGapsField(null), null);
    assert.deepEqual(spentGapsField([]), []);
  });
});
