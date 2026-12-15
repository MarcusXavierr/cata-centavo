import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isSelfTransfer } from "../../src/core/self-transfer.ts";
import type { TaxonomyId } from "../../src/core/taxonomy.ts";
import { derived } from "../fakes/transaction-builder.ts";

describe("isSelfTransfer", () => {
  it("excludes anything resolved to Same person transfer", () => {
    assert.equal(isSelfTransfer(derived({ categoryId: null, category: "04000000", categorySrc: "override", subcategory: null })), true);
  });

  const LEAVES: readonly TaxonomyId[] = ["04010000", "04020000", "04030000", "05100000"];
  for (const leaf of LEAVES) {
    it(`excludes a row whose resolved subcategory is ${leaf}`, () => {
      assert.equal(isSelfTransfer(derived({ categoryId: leaf })), true);
    });
  }

  it("counts a row whose Pluggy leaf is a card bill payment but whose winning branch has no subcategory", () => {
    assert.equal(isSelfTransfer(derived({ categoryId: "05100000", category: "11000000", categorySrc: "override", subcategory: null })), false);
  });

  it("excludes a row corrected to credit card payment whatever Pluggy said", () => {
    assert.equal(isSelfTransfer(derived({ categoryId: "05000000", category: "05000000", categorySrc: "override", subcategory: "05100000" })), true);
  });

  it("counts an ordinary transfer and its other subcategories", () => {
    assert.equal(isSelfTransfer(derived({ categoryId: "05000000" })), false);
    assert.equal(isSelfTransfer(derived({ categoryId: "05090004" })), false);
  });
});
