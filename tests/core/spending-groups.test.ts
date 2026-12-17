import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { overlapWith, spendingGroupNameKey } from "../../src/core/spending-groups.ts";

describe("spendingGroupNameKey", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["Délivery  Já", "delivery ja"],
    ["  UBER e 99 ", "uber e 99"],
    ["Carro", "carro"],
    ["délivery ", "delivery"],
  ];
  for (const [name, key] of cases) {
    it(`folds ${JSON.stringify(name)} to ${JSON.stringify(key)}`, () => {
      assert.equal(spendingGroupNameKey(name), key);
    });
  }
});

describe("overlapWith", () => {
  const spent = new Map([["a", 1_000], ["b", 2_000], ["c", 3_000], ["d", 4_000], ["e", 500]]);
  const delivery = { id: "grp_1", name: "Delivery", ids: ["a", "b", "c", "x"] };
  const food = { id: "grp_2", name: "Food", ids: ["a", "b", "c", "d"] };

  it("names the group sharing more than half of the new rows, with what they spent", () => {
    assert.deepEqual(overlapWith(["a", "b", "c", "e"], [delivery], spent), {
      id: "grp_1",
      name: "Delivery",
      sharedRows: 3,
      newRows: 4,
      sharedSpentCents: 6_000,
    });
  });

  it("ignores a group sharing exactly half", () => {
    assert.equal(overlapWith(["a", "b", "d", "e"], [{ ...delivery, ids: ["a", "b"] }], spent), null);
  });

  it("picks the group sharing the most", () => {
    assert.equal(overlapWith(["a", "b", "c", "d"], [delivery, food], spent)?.name, "Food");
  });

  it("finds nothing when the new match catches no row", () => {
    assert.equal(overlapWith([], [delivery], spent), null);
  });
});
