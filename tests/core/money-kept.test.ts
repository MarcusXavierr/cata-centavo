import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isInvestment, isSavingsPot, SAVINGS_POT_OPERATIONS } from "../../src/core/money-kept.ts";
import type { TaxonomyId } from "../../src/core/taxonomy.ts";
import { derived } from "../fakes/transaction-builder.ts";

const POT = "TRANSFERENCIA_SALDO_RESERVADO";

describe("isSavingsPot", () => {
  it("recognises a row Pluggy tags as a reserved-balance transfer, whatever its category", () => {
    assert.equal(isSavingsPot(derived({ categoryId: "05060000", operationType: POT })), true);
    assert.equal(isSavingsPot(derived({ categoryId: "04000000", operationType: POT })), true);
    assert.equal(isSavingsPot(derived({ categoryId: null, operationType: POT })), true);
  });

  const NOT_POTS: readonly { readonly name: string; readonly operationType: string | null }[] = [
    { name: "an untagged row", operationType: null },
    { name: "a PIX", operationType: "PIX" },
    { name: "the code in lower case", operationType: "transferencia_saldo_reservado" },
    { name: "the code with a trailing space", operationType: `${POT} ` },
    { name: "a code that only starts like it", operationType: "TRANSFERENCIA" },
  ];

  for (const { name, operationType } of NOT_POTS) {
    it(`does not take ${name} for a pot`, () => {
      assert.equal(isSavingsPot(derived({ categoryId: "05060000", operationType })), false);
    });
  }

  it("lists the pot code as data", () => {
    assert.deepEqual([...SAVINGS_POT_OPERATIONS], [POT]);
  });
});

describe("isInvestment", () => {
  const SAVED: readonly TaxonomyId[] = ["03000000", "03010000", "03020000", "03030000", "03040000", "03050000", "03070000"];
  for (const id of SAVED) {
    it(`counts a row resolved to ${id} as an investment`, () => {
      assert.equal(isInvestment(derived({ categoryId: id })), true);
    });
  }

  it("leaves interest and dividends out", () => {
    assert.equal(isInvestment(derived({ categoryId: "03060000" })), false);
  });

  it("reads the resolved category, not the leaf Pluggy sent", () => {
    assert.equal(isInvestment(derived({ categoryId: "03010000", category: "11000000", categorySrc: "override", subcategory: null })), false);
    assert.equal(isInvestment(derived({ categoryId: "05000000", category: "03000000", categorySrc: "override", subcategory: "03020000" })), true);
  });

  it("does not count another group or an uncategorized row", () => {
    assert.equal(isInvestment(derived({ categoryId: "05000000" })), false);
    assert.equal(isInvestment(derived({ categoryId: null })), false);
  });
});
