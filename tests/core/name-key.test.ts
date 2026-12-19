import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { nameKey } from "../../src/core/name-key.ts";

describe("nameKey", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["Délivery  Já", "delivery ja"],
    ["  UBER e 99 ", "uber e 99"],
    ["Carro", "carro"],
    ["délivery ", "delivery"],
    ["Cartão da Ana", "cartao da ana"],
  ];
  for (const [name, key] of cases) {
    it(`folds ${JSON.stringify(name)} to ${JSON.stringify(key)}`, () => {
      assert.equal(nameKey(name), key);
    });
  }
});
