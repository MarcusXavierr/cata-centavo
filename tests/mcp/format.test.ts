import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { prune, toDecimal, toPercent } from "../../src/mcp/format.ts";

describe("toDecimal", () => {
  const money = [
    { cents: 0, text: "0.00", why: "zero is a real number and must survive" },
    { cents: 5, text: "0.05" },
    { cents: 150000, text: "1500.00" },
    { cents: 123456, text: "1234.56" },
    { cents: -80025, text: "-800.25" },
  ];

  for (const { cents, text, why } of money) {
    let suffix = "";
    if (why !== undefined) {
      suffix = `: ${why}`;
    }

    it(`formats ${cents} cents as ${text}${suffix}`, () => {
      assert.equal(toDecimal(cents), text);
    });
  }
});

describe("toPercent", () => {
  const percents = [
    { tenths: 125, text: "12.5" },
    { tenths: -3, text: "-0.3" },
    { tenths: 0, text: "0.0" },
    { tenths: -667, text: "-66.7" },
    { tenths: 10, text: "1.0" },
    { tenths: 8_999_000, text: "899900.0" },
  ];

  for (const { tenths, text } of percents) {
    it(`formats ${tenths} tenths of a percent as ${text}`, () => {
      assert.equal(toPercent(tenths), text);
    });
  }
});

describe("prune", () => {
  const pruning = [
    { input: { a: null }, output: {}, why: "null is dropped" },
    { input: { a: undefined }, output: {}, why: "undefined is dropped" },
    { input: { a: 0 }, output: { a: 0 }, why: "zero survives — a zero balance is not absence" },
    { input: { a: "" }, output: { a: "" }, why: "empty string survives" },
    { input: { a: false }, output: { a: false }, why: "false survives" },
    { input: { a: { b: null, c: 1 } }, output: { a: { c: 1 } }, why: "nested" },
    { input: [null, 0, undefined, false], output: [0, false], why: "arrays omit only absent values" },
  ];

  for (const { input, output, why } of pruning) {
    it(why, () => {
      assert.deepEqual(prune(input), output);
    });
  }
});
