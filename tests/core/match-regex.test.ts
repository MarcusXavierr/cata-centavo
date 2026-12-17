import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compileMatchRegex, regexProblem } from "../../src/core/match-regex.ts";

const BACKREFERENCE = "uses a backreference, which is refused because it can make a search hang";
const LOOKAROUND = "uses a lookaround, which is refused because it can make a search hang";
const NESTED = "uses a nested quantifier such as (a+)+, which is refused because it can make a search hang";
const TOO_MANY = "uses more than 3 variable repeats (*, +, ? or {n,m}), which is refused because it can make a search hang";

describe("regexProblem", () => {
  const ACCEPTED: readonly string[] = [
    "ifood",
    "ifood|rappi",
    "^uber|99 ?pop",
    "(a+)?",
    "(ab)+",
    "a+b+",
    "[a+]+",
    "[(]+",
    "\\(a+\\)+",
    "(?:ab)*",
    "(a+)",
    "(a{2})",
    "(a+){1}",
    "(a+){0,1}",
    "(?<name>ab)+",
    "\\p{L}+",
    "(\\p{L})+",
    "\\u{1F600}",
    "[\\]a+]+",
    "\\d{2}/\\d{2}",
    "a".repeat(200),
    ".*.*.*x",
    "a+?b*?c??",
    "\\d{2}/\\d{2}/\\d{4}",
    "a{3}b{2,2}c{1,4}",
  ];

  for (const pattern of ACCEPTED) {
    it(`accepts ${JSON.stringify(pattern.slice(0, 40))}`, () => {
      assert.equal(regexProblem(pattern), null);
    });
  }

  const REFUSED: readonly { readonly pattern: string; readonly problem: string }[] = [
    { pattern: "a".repeat(201), problem: "is longer than 200 characters" },
    { pattern: "(", problem: "does not compile: Invalid regular expression: /(/iu: Unterminated group" },
    { pattern: "a{", problem: "does not compile: Invalid regular expression: /a{/iu: Incomplete quantifier" },
    { pattern: "(a)\\1", problem: BACKREFERENCE },
    { pattern: "(?<x>a)\\k<x>", problem: BACKREFERENCE },
    { pattern: "(?=x)", problem: LOOKAROUND },
    { pattern: "(?!x)", problem: LOOKAROUND },
    { pattern: "(?<=x)a", problem: LOOKAROUND },
    { pattern: "(?<!x)a", problem: LOOKAROUND },
    { pattern: "(a+)+$", problem: NESTED },
    { pattern: "(a*)*", problem: NESTED },
    { pattern: "(a?)+", problem: NESTED },
    { pattern: "(?:a|b+)*", problem: NESTED },
    { pattern: "((ab)+)+", problem: NESTED },
    { pattern: "(a{2,})+", problem: NESTED },
    { pattern: "(\\d+){3}", problem: NESTED },
    { pattern: "(a+){2,}", problem: NESTED },
    { pattern: "(a+){1,2}", problem: NESTED },
    { pattern: "(a+)+?", problem: NESTED },
    { pattern: "(x(a+)b)*", problem: NESTED },
    { pattern: "(\\p{L}+)+", problem: NESTED },
    { pattern: ".*.*.*.*#", problem: TOO_MANY },
    { pattern: "a?a?a?a?aaaa", problem: TOO_MANY },
    { pattern: "\\w+\\s*\\w+\\s*", problem: TOO_MANY },
    { pattern: "a{0,2}b{1,}c{2,3}d+", problem: TOO_MANY },
  ];

  for (const { pattern, problem } of REFUSED) {
    it(`refuses ${JSON.stringify(pattern.slice(0, 40))}`, () => {
      assert.equal(regexProblem(pattern), problem);
    });
  }

  it("refuses an overlong pattern before trying to compile it", () => {
    assert.equal(regexProblem(`(${"a".repeat(200)}`), "is longer than 200 characters");
  });

  it("refuses adjacent repeats that backtrack polynomially before they reach a row", () => {
    assert.equal(regexProblem(".*.*.*.*.*.*#"), TOO_MANY);
  });

  it("does not catch overlapping alternation, a documented gap", () => {
    assert.equal(regexProblem("(a|a)*"), null);
  });
});

describe("compileMatchRegex", () => {
  it("matches without regard to case or accents", () => {
    const regex = compileMatchRegex("açaí");
    assert.equal(regex.test("ACAI DO ZE"), true);
    assert.equal(regex.test("ACARAJE"), false);
  });

  it("compiles each pattern once", () => {
    assert.equal(compileMatchRegex("^uber"), compileMatchRegex("^uber"));
  });

  it("keeps the memo bounded, and still answers once it has been cleared", () => {
    const first = compileMatchRegex("memo-0");
    for (let index = 1; index <= 300; index += 1) {
      compileMatchRegex(`memo-${String(index)}`);
    }
    const again = compileMatchRegex("memo-0");
    assert.notEqual(again, first);
    assert.equal(again.test("MEMO-0"), true);
  });

  it("refuses a pattern the policy refuses, naming the reason", () => {
    assert.throws(() => compileMatchRegex("(a+)+$"), { message: `Refused regex "(a+)+$": ${NESTED}` });
  });
});
