import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  amountProblem,
  cardIdProblem,
  cardLastFourProblem,
  cardNameProblem,
  cnpjRootProblem,
  conditionLayout,
  CONDITION_KINDS,
  documentProblem,
  evaluateFlags,
  mccProblem,
  normalizeMatch,
  paymentMethodProblem,
  textProblem,
  type ConditionSlot,
  type MatchRule,
  type TransactionMatch,
} from "../../src/core/transaction-match.ts";

describe("normalizeMatch", () => {
  const CASES: readonly { readonly name: string; readonly rule: MatchRule; readonly expected: MatchRule }[] = [
    { name: "keeps a category as given", rule: { category: "11020000" }, expected: { category: "11020000" } },
    { name: "reduces a punctuated CNPJ to digits", rule: { document: "12.345.678/0001-90" }, expected: { document: "12345678000190" } },
    { name: "reduces a spaced CPF to digits", rule: { document: " 123 456 789 09 " }, expected: { document: "12345678909" } },
    { name: "reduces a punctuated CNPJ root to digits", rule: { cnpjRoot: "12.345.678" }, expected: { cnpjRoot: "12345678" } },
    { name: "normalizes text like a stored description", rule: { text: "iFood Mercado LTDA" }, expected: { text: "IFOOD MERCADO" } },
    { name: "strips accents from text", rule: { text: "Açaí" }, expected: { text: "ACAI" } },
    { name: "keeps a regex as given", rule: { regex: "ifood|rappi" }, expected: { regex: "ifood|rappi" } },
    { name: "keeps an account id", rule: { accountId: "acc-1" }, expected: { accountId: "acc-1" } },
    { name: "keeps an account type", rule: { accountType: "CREDIT" }, expected: { accountType: "CREDIT" } },
    { name: "uppercases a payment method", rule: { paymentMethod: "pix" }, expected: { paymentMethod: "PIX" } },
    { name: "strips leading zeros from an MCC", rule: { mcc: "0742" }, expected: { mcc: "742" } },
    { name: "keeps an MCC without leading zeros", rule: { mcc: "5812" }, expected: { mcc: "5812" } },
    { name: "keeps one zero of an all-zero MCC", rule: { mcc: "0000" }, expected: { mcc: "0" } },
    { name: "keeps an amount range", rule: { amount: { minAmountCents: -5_000, maxAmountCents: -1_000 } }, expected: { amount: { minAmountCents: -5_000, maxAmountCents: -1_000 } } },
    { name: "keeps a card's last four", rule: { cardLastFour: "1111" }, expected: { cardLastFour: "1111" } },
    { name: "strips punctuation and spaces from a card's last four", rule: { cardLastFour: " 1-111" }, expected: { cardLastFour: "1111" } },
    { name: "keeps none for rows without a card number", rule: { cardLastFour: "none" }, expected: { cardLastFour: "none" } },
    { name: "folds a card name like a saved name", rule: { card: "  Cartão da  ANA " }, expected: { card: "cartao da ana" } },
    { name: "keeps a card id as given", rule: { cardId: "card_0123456789ab" }, expected: { cardId: "card_0123456789ab" } },
  ];

  for (const { name, rule, expected } of CASES) {
    it(name, () => {
      assert.deepEqual(normalizeMatch({ any: [rule] }), { any: [expected] });
    });
  }

  it("normalizes exclude rules too, and every condition of a rule", () => {
    const match = normalizeMatch({
      any: [{ regex: "ifood", paymentMethod: "Pix" }],
      exclude: [{ text: "ifood mercado", mcc: "0742" }],
    });
    assert.deepEqual(match, {
      any: [{ regex: "ifood", paymentMethod: "PIX" }],
      exclude: [{ text: "IFOOD MERCADO", mcc: "742" }],
    });
  });

  it("drops conditions given as undefined, so the canonical form has no empty keys", () => {
    assert.deepEqual(normalizeMatch({ any: [{ regex: "uber", mcc: undefined }], exclude: undefined }), { any: [{ regex: "uber" }] });
  });

  it("keeps an empty exclude list out of the canonical form", () => {
    assert.deepEqual(normalizeMatch({ any: [{ regex: "uber" }], exclude: [] }), { any: [{ regex: "uber" }] });
  });
});

describe("condition validators", () => {
  const CASES: readonly { readonly name: string; readonly problem: string | null }[] = [
    { name: "a CNPJ", problem: documentProblem("12.345.678/0001-90") },
    { name: "a CPF", problem: documentProblem("123.456.789-09") },
    { name: "a CNPJ root", problem: cnpjRootProblem("12.345.678") },
    { name: "plain text", problem: textProblem("ifood") },
    { name: "digits as text", problem: textProblem("12345678000190") },
    { name: "a one-digit MCC", problem: mccProblem("7") },
    { name: "a four-digit MCC", problem: mccProblem("0742") },
    { name: "a payment method", problem: paymentMethodProblem("PIX") },
    { name: "a payment method with an underscore", problem: paymentMethodProblem("CREDIT_CARD") },
    { name: "a twenty-character payment method", problem: paymentMethodProblem("A".repeat(20)) },
    { name: "a lower bound alone", problem: amountProblem({ minAmountCents: -100 }) },
    { name: "an upper bound alone", problem: amountProblem({ maxAmountCents: -100 }) },
    { name: "equal bounds", problem: amountProblem({ minAmountCents: -100, maxAmountCents: -100 }) },
    { name: "a card's last four", problem: cardLastFourProblem("1111") },
    { name: "a card's last four with punctuation", problem: cardLastFourProblem(" 1-111") },
    { name: "none for rows without a card number", problem: cardLastFourProblem("none") },
    { name: "a card name", problem: cardNameProblem("Cartão da Ana") },
    { name: "a card id", problem: cardIdProblem("card_0123456789ab") },
  ];

  for (const { name, problem } of CASES) {
    it(`accepts ${name}`, () => {
      assert.equal(problem, null);
    });
  }

  const REFUSALS: readonly { readonly name: string; readonly problem: string | null; readonly expected: string }[] = [
    { name: "a short document", problem: documentProblem("123"), expected: "must be a CPF (11 digits) or a CNPJ (14 digits)" },
    { name: "a twelve-digit document", problem: documentProblem("123456789012"), expected: "must be a CPF (11 digits) or a CNPJ (14 digits)" },
    { name: "a document with letters", problem: documentProblem("1234567890A"), expected: "must be a CPF (11 digits) or a CNPJ (14 digits)" },
    { name: "a seven-digit CNPJ root", problem: cnpjRootProblem("1234567"), expected: "must be the first 8 digits of a CNPJ" },
    { name: "a nine-digit CNPJ root", problem: cnpjRootProblem("123456789"), expected: "must be the first 8 digits of a CNPJ" },
    { name: "a CNPJ root with letters", problem: cnpjRootProblem("1234567A"), expected: "must be the first 8 digits of a CNPJ" },
    { name: "text that normalizes to nothing", problem: textProblem("LTDA"), expected: "must contain a word once accents, case and legal suffixes like LTDA are set aside" },
    { name: "blank text", problem: textProblem("   "), expected: "must contain a word once accents, case and legal suffixes like LTDA are set aside" },
    { name: "a five-digit MCC", problem: mccProblem("12345"), expected: "must be 1 to 4 digits" },
    { name: "an empty MCC", problem: mccProblem(""), expected: "must be 1 to 4 digits" },
    { name: "an MCC with letters", problem: mccProblem("58a2"), expected: "must be 1 to 4 digits" },
    { name: "an empty payment method", problem: paymentMethodProblem(""), expected: "must be 1 to 20 letters or underscores, such as PIX" },
    { name: "a payment method with a space", problem: paymentMethodProblem("PIX X"), expected: "must be 1 to 20 letters or underscores, such as PIX" },
    { name: "a 21-character payment method", problem: paymentMethodProblem("A".repeat(21)), expected: "must be 1 to 20 letters or underscores, such as PIX" },
    { name: "an empty amount", problem: amountProblem({}), expected: "must have minAmountCents, maxAmountCents or both" },
    { name: "an inverted amount", problem: amountProblem({ minAmountCents: 10, maxAmountCents: 5 }), expected: "must not have minAmountCents above maxAmountCents" },
    ...["12345", "12a4", "111", "", "NONE"].map((value) => ({
      name: `${JSON.stringify(value)} as a card's last four`,
      problem: cardLastFourProblem(value),
      expected: 'must be the last 4 digits of a card, or "none" for rows without a card number',
    })),
    { name: "a blank card name", problem: cardNameProblem("   "), expected: "must be the name of a card saved with saveCard" },
    ...["card_0123456789a", "card_0123456789AB", "grp_0123456789ab", "card_0123456789abc", ""].map((value) => ({
      name: `${JSON.stringify(value)} as a card id`,
      problem: cardIdProblem(value),
      expected: "must be a card id like card_0123456789ab, as listCards shows it",
    })),
  ];

  for (const { name, problem, expected } of REFUSALS) {
    it(`refuses ${name}`, () => {
      assert.equal(problem, expected);
    });
  }
});

describe("conditionLayout", () => {
  it("lists the any rules first, then the excludes, each rule's conditions in the canonical kind order", () => {
    const match: TransactionMatch = {
      any: [{ paymentMethod: "PIX", regex: "ifood" }, { category: "11020000" }],
      exclude: [{ amount: { minAmountCents: 0 }, text: "MERCADO" }],
    };
    const expected: readonly ConditionSlot[] = [
      { part: "any", rule: 0, kind: "regex" },
      { part: "any", rule: 0, kind: "paymentMethod" },
      { part: "any", rule: 1, kind: "category" },
      { part: "exclude", rule: 0, kind: "text" },
      { part: "exclude", rule: 0, kind: "amount" },
    ];
    assert.deepEqual(conditionLayout(match), expected);
  });

  it("orders every kind the same way, whatever order the rule was written in", () => {
    const everything: MatchRule = {
      amount: { minAmountCents: -1 }, mcc: "1", paymentMethod: "PIX", accountType: "BANK", accountId: "a",
      regex: "x", text: "X", cnpjRoot: "12345678", document: "12345678909", category: "none", cardLastFour: "1111", card: "ana", cardId: "card_0123456789ab",
    };
    assert.deepEqual(conditionLayout({ any: [everything] }).map((slot) => slot.kind), [...CONDITION_KINDS]);
    assert.deepEqual(CONDITION_KINDS, ["category", "document", "cnpjRoot", "text", "regex", "accountId", "accountType", "paymentMethod", "mcc", "amount", "cardLastFour", "card", "cardId"]);
  });

  it("keeps every kind a stored match could already use at its old place, so saved groups and preview flags don't move", () => {
    const before = ["category", "document", "cnpjRoot", "text", "regex", "accountId", "accountType", "paymentMethod", "mcc", "amount"];
    assert.deepEqual(CONDITION_KINDS.slice(0, before.length), before);
    const old: MatchRule = { amount: { maxAmountCents: 0 }, mcc: "1", accountId: "a", regex: "x", category: "none" };
    assert.deepEqual(conditionLayout({ any: [old] }).map((slot) => slot.kind), ["category", "regex", "accountId", "mcc", "amount"]);
  });
});

describe("evaluateFlags", () => {
  const DELIVERY: TransactionMatch = {
    any: [{ category: "11020000" }, { regex: "ifood", paymentMethod: "PIX" }],
    exclude: [{ text: "IFOOD MERCADO" }, { mcc: "5411" }],
  };
  const layout = conditionLayout(DELIVERY);

  const CASES: readonly {
    readonly name: string;
    readonly flags: readonly boolean[];
    readonly expected: ReturnType<typeof evaluateFlags>;
  }[] = [
    {
      name: "a row caught by a single-condition rule",
      flags: [true, false, false, false, false],
      expected: { matched: true, caughtBy: [0], excludedBy: [], partialOf: [] },
    },
    {
      name: "a row caught by an AND rule",
      flags: [false, true, true, false, false],
      expected: { matched: true, caughtBy: [1], excludedBy: [], partialOf: [] },
    },
    {
      name: "a row caught by two rules",
      flags: [true, true, true, false, false],
      expected: { matched: true, caughtBy: [0, 1], excludedBy: [], partialOf: [] },
    },
    {
      name: "a caught row an exclude removes",
      flags: [true, false, false, true, false],
      expected: { matched: false, caughtBy: [0], excludedBy: [0], partialOf: [] },
    },
    {
      name: "a caught row both excludes remove",
      flags: [true, false, false, true, true],
      expected: { matched: false, caughtBy: [0], excludedBy: [0, 1], partialOf: [] },
    },
    {
      name: "a row that meets half of the AND rule",
      flags: [false, true, false, false, false],
      expected: { matched: false, caughtBy: [], excludedBy: [], partialOf: [{ rule: 1, missing: ["paymentMethod"] }] },
    },
    {
      name: "a caught row that also meets half of the AND rule",
      flags: [true, false, true, false, false],
      expected: { matched: true, caughtBy: [0], excludedBy: [], partialOf: [{ rule: 1, missing: ["regex"] }] },
    },
    {
      name: "a row that meets nothing",
      flags: [false, false, false, false, false],
      expected: { matched: false, caughtBy: [], excludedBy: [], partialOf: [] },
    },
    {
      name: "an exclude with nothing caught",
      flags: [false, false, false, true, false],
      expected: { matched: false, caughtBy: [], excludedBy: [0], partialOf: [] },
    },
  ];

  for (const { name, flags, expected } of CASES) {
    it(name, () => {
      assert.deepEqual(evaluateFlags(layout, flags), expected);
    });
  }

  it("never reports a single-condition rule as partial", () => {
    const single = conditionLayout({ any: [{ regex: "ifood" }] });
    assert.deepEqual(evaluateFlags(single, [false]).partialOf, []);
  });

  it("reports every missing condition of a partial rule, in kind order", () => {
    const three = conditionLayout({ any: [{ mcc: "5812", regex: "ifood", paymentMethod: "PIX" }] });
    assert.deepEqual(evaluateFlags(three, [true, false, false]).partialOf, [{ rule: 0, missing: ["paymentMethod", "mcc"] }]);
  });

  it("treats an exclude rule with two conditions as removing only when both hold", () => {
    const match = conditionLayout({ any: [{ regex: "x" }], exclude: [{ text: "Y", mcc: "1" }] });
    assert.equal(evaluateFlags(match, [true, true, false]).matched, true);
    assert.equal(evaluateFlags(match, [true, true, true]).matched, false);
  });
});
