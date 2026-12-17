import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isExcludedTransfer, isSelfTransfer } from "../../src/core/self-transfer.ts";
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

describe("isSelfTransfer keeps the label for recurring payments and the bill summary", () => {
  it("still excludes an uncorrected checking debit Pluggy called a card bill payment", () => {
    assert.equal(isSelfTransfer(derived({ accountType: "BANK", categoryId: "05100000", amountCents: -20_000 })), true);
  });
});

describe("isExcludedTransfer: what the spending totals leave out by category (ADR-0018)", () => {
  const bankDebit = { accountType: "BANK" as const, amountCents: -20_000 };
  const cases: readonly { readonly name: string; readonly row: ReturnType<typeof derived>; readonly excluded: boolean }[] = [
    { name: "Same person transfer", row: derived({ ...bankDebit, categoryId: "04000000" }), excluded: true },
    { name: "a card debit labelled credit card payment", row: derived({ accountType: "CREDIT", amountCents: -20_000, categoryId: "05100000" }), excluded: true },
    { name: "a card credit labelled credit card payment", row: derived({ accountType: "CREDIT", amountCents: 20_000, categoryId: "05100000" }), excluded: true },
    { name: "a checking credit labelled credit card payment", row: derived({ accountType: "BANK", amountCents: 20_000, categoryId: "05100000" }), excluded: true },
    { name: "a checking debit Pluggy labelled credit card payment", row: derived({ ...bankDebit, categoryId: "05100000" }), excluded: false },
    {
      name: "a checking debit whose snapshot remembers credit card payment",
      row: derived({ ...bankDebit, categoryId: null, category: "05000000", categorySrc: "pluggy", subcategory: "05100000" }),
      excluded: false,
    },
    {
      name: "a checking debit the merchant code calls credit card payment",
      row: derived({ ...bankDebit, categoryId: null, category: "05000000", categorySrc: "mcc", subcategory: "05100000" }),
      excluded: false,
    },
    {
      name: "a checking debit the user corrected to credit card payment",
      row: derived({ ...bankDebit, categoryId: "05000000", category: "05000000", categorySrc: "override", subcategory: "05100000" }),
      excluded: true,
    },
    {
      name: "a checking debit a counterparty rule files as credit card payment",
      row: derived({ ...bankDebit, categoryId: "05000000", category: "05000000", categorySrc: "counterparty", subcategory: "05100000" }),
      excluded: true,
    },
    { name: "an ordinary transfer", row: derived({ ...bankDebit, categoryId: "05000000" }), excluded: false },
  ];
  for (const { name, row, excluded } of cases) {
    it(`${name}: ${String(excluded)}`, () => {
      assert.equal(isExcludedTransfer(row), excluded);
    });
  }
});
