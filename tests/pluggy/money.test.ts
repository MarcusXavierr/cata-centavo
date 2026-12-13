import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fractionToPercent } from "../../src/pluggy/money.ts";

describe("fractionToPercent", () => {
  const cases = [
    { fraction: 0.234567, expected: "23.4567" },
    { fraction: 0.2, expected: "20" },
    { fraction: 0.05, expected: "5" },
    { fraction: 1.5, expected: "150" },
    { fraction: 1, expected: "100" },
    { fraction: 0.000001, expected: "0.0001" },
    { fraction: 0.123, expected: "12.3" },
    { fraction: 1e-7, expected: "0.00001" },
    { fraction: 12.34567, expected: "1234.567" },
    { fraction: -0.0125, expected: "-1.25" },
    { fraction: 0, expected: "0" },
  ] as const;

  for (const { fraction, expected } of cases) {
    it(`turns the fraction ${fraction} into ${expected} percent`, () => {
      assert.equal(fractionToPercent(fraction), expected);
    });
  }
});
