import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BRANCHES,
  IDENTITY_CATEGORY,
  isManualCategory,
  resolveCategory,
  type CategorySource,
  type DerivedColumns,
} from "../../src/core/category-source.ts";

/** A branch that knows only the group. */
function group(id: string) {
  return { group: id, leaf: null };
}

const NONE = { group: null, leaf: null };

const ALL: DerivedColumns = {
  override: group("01000000"),
  counterparty: group("02000000"),
  identity: group("04000000"),
  pluggy: group("03000000"),
  snapshot: group("04000000"),
  learned: group("05000000"),
  mcc: group("06000000"),
};

const PRECEDENCE_CASES: readonly {
  readonly name: string;
  readonly columns: DerivedColumns;
  readonly category: string | null;
  readonly source: CategorySource | null;
}[] = [
  { name: "an override beats everything", columns: ALL, category: "01000000", source: "override" },
  { name: "a manual counterparty beats Pluggy", columns: { ...ALL, override: NONE }, category: "02000000", source: "counterparty" },
  { name: "a manual counterparty beats the owner's CPF", columns: { ...ALL, override: NONE }, category: "02000000", source: "counterparty" },
  { name: "the owner's CPF beats Pluggy", columns: { ...ALL, override: NONE, counterparty: NONE }, category: "04000000", source: "identity" },
  { name: "live Pluggy beats the harvest", columns: { ...ALL, override: NONE, counterparty: NONE, identity: NONE }, category: "03000000", source: "pluggy" },
  { name: "the snapshot answers once live Pluggy goes quiet", columns: { ...ALL, override: NONE, counterparty: NONE, identity: NONE, pluggy: NONE, snapshot: group("07000000") }, category: "07000000", source: "pluggy" },
  { name: "a learned counterparty beats the MCC", columns: { override: NONE, counterparty: NONE, identity: NONE, pluggy: NONE, snapshot: NONE, learned: group("05000000"), mcc: group("06000000") }, category: "05000000", source: "learned" },
  { name: "the MCC is the last resort", columns: { override: NONE, counterparty: NONE, identity: NONE, pluggy: NONE, snapshot: NONE, learned: NONE, mcc: group("06000000") }, category: "06000000", source: "mcc" },
  { name: "nothing matched", columns: { override: NONE, counterparty: NONE, identity: NONE, pluggy: NONE, snapshot: NONE, learned: NONE, mcc: NONE }, category: null, source: null },
];

describe("resolveCategory", () => {
  for (const { name, columns, category, source } of PRECEDENCE_CASES) {
    it(name, () => {
      assert.deepEqual(resolveCategory(columns), { category, categorySrc: source, subcategory: null });
    });
  }
});

const QUIET: DerivedColumns = { override: NONE, counterparty: NONE, identity: NONE, pluggy: NONE, snapshot: NONE, learned: NONE, mcc: NONE };

const SUBCATEGORY_CASES: readonly {
  readonly name: string;
  readonly columns: DerivedColumns;
  readonly subcategory: string | null;
}[] = [
  {
    name: "an override to a group drops the Pluggy leaf it beat",
    columns: { ...QUIET, override: group("19000000"), pluggy: { group: "11000000", leaf: "11020000" } },
    subcategory: null,
  },
  {
    name: "an override below a group reports its own id",
    columns: { ...QUIET, override: { group: "19000000", leaf: "19010000" }, pluggy: { group: "11000000", leaf: "11020000" } },
    subcategory: "19010000",
  },
  {
    name: "a Pluggy leaf below its group is the subcategory",
    columns: { ...QUIET, pluggy: { group: "19000000", leaf: "19010000" } },
    subcategory: "19010000",
  },
  {
    name: "a three-level leaf is reported at its own depth",
    columns: { ...QUIET, snapshot: { group: "19000000", leaf: "19050001" } },
    subcategory: "19050001",
  },
  {
    name: "a leaf equal to its group is no subcategory",
    columns: { ...QUIET, pluggy: { group: "19000000", leaf: "19000000" } },
    subcategory: null,
  },
  {
    name: "the owner's CPF gives no subcategory, even over a Pluggy leaf",
    columns: { ...QUIET, identity: group("04000000"), pluggy: { group: "05000000", leaf: "05070000" } },
    subcategory: null,
  },
  {
    name: "a learned category has no subcategory",
    columns: { ...QUIET, learned: group("11000000"), mcc: { group: "19000000", leaf: "19010000" } },
    subcategory: null,
  },
  {
    name: "the MCC table's subcategory counts when the MCC decides",
    columns: { ...QUIET, mcc: { group: "19000000", leaf: "19010000" } },
    subcategory: "19010000",
  },
  {
    name: "a leaf without a group never decides anything",
    columns: { ...QUIET, pluggy: { group: null, leaf: "77770000" }, mcc: group("19000000") },
    subcategory: null,
  },
];

describe("resolveCategory's subcategory", () => {
  for (const { name, columns, subcategory } of SUBCATEGORY_CASES) {
    it(name, () => {
      assert.equal(resolveCategory(columns).subcategory, subcategory);
    });
  }
});

describe("the identity branch", () => {
  it("sits after the manual counterparty and before Pluggy", () => {
    assert.deepEqual(BRANCHES.slice(1, 4), ["counterparty", "identity", "pluggy"]);
  });

  it("resolves to Same person transfer", () => {
    assert.equal(IDENTITY_CATEGORY, "04000000");
  });
});

describe("isManualCategory", () => {
  const CASES: readonly { readonly source: CategorySource | null; readonly manual: boolean }[] = [
    { source: "override", manual: true },
    { source: "counterparty", manual: true },
    { source: "identity", manual: false },
    { source: "pluggy", manual: false },
    { source: "learned", manual: false },
    { source: "mcc", manual: false },
    { source: null, manual: false },
  ];

  for (const { source, manual } of CASES) {
    it(`tells whether ${String(source)} is a correction the user made: ${String(manual)}`, () => {
      assert.equal(isManualCategory({ categorySrc: source }), manual);
    });
  }
});
