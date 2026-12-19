import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { matchInput } from "../../../src/mcp/tools/match-input.ts";

function firstIssue(input: unknown): string {
  const parsed = matchInput.safeParse(input);
  assert.equal(parsed.success, false);
  const issue = parsed.error?.issues[0];
  assert.ok(issue !== undefined);
  return `${issue.path.join(".")} ${issue.message}`;
}

describe("matchInput", () => {
  it("accepts the delivery match", () => {
    const delivery = {
      any: [{ category: "11020000" }, { regex: "ifood|rappi" }, { regex: "ifood", paymentMethod: "PIX" }],
      exclude: [{ text: "ifood mercado" }],
    };
    assert.deepEqual(matchInput.parse(delivery), delivery);
  });

  it("accepts every condition kind in one rule", () => {
    const rule = {
      category: "none", document: "12.345.678/0001-90", cnpjRoot: "12.345.678", text: "uber", regex: "^uber",
      accountId: "acc-1", accountType: "CREDIT", paymentMethod: "pix", mcc: "0742", amount: { minAmountCents: -5_000, maxAmountCents: -1_000 },
      cardLastFour: "1-111", card: "Cartão da Ana", cardId: "card_0123456789ab",
    };
    assert.deepEqual(matchInput.parse({ any: [rule] }), { any: [rule] });
  });

  it("accepts none as a card's last four, for rows without a card number", () => {
    assert.deepEqual(matchInput.parse({ any: [{ accountId: "acc-1", cardLastFour: "none" }] }), { any: [{ accountId: "acc-1", cardLastFour: "none" }] });
  });

  it("accepts twenty rules and twenty excludes", () => {
    const rules = Array.from({ length: 20 }, (_unused, index) => ({ text: `shop ${String(index)}` }));
    assert.equal(matchInput.safeParse({ any: rules, exclude: rules }).success, true);
  });

  const REFUSALS: readonly { readonly name: string; readonly input: unknown; readonly expected: string }[] = [
    { name: "a regex that does not compile, by its path", input: { any: [{ category: "11020000" }, { regex: "(" }] }, expected: "any.1.regex does not compile: Invalid regular expression: /(/iu: Unterminated group" },
    { name: "a nested quantifier", input: { any: [{ regex: "(a+)+$" }] }, expected: "any.0.regex uses a nested quantifier such as (a+)+, which is refused because it can make a search hang" },
    { name: "an unknown category", input: { any: [{ category: "12345678" }] }, expected: 'any.0.category must be a category id from the tree, or "none" for uncategorized' },
    { name: "a short document in an exclude", input: { any: [{ text: "x" }], exclude: [{ document: "123" }] }, expected: "exclude.0.document must be a CPF (11 digits) or a CNPJ (14 digits)" },
    { name: "a seven-digit CNPJ root", input: { any: [{ cnpjRoot: "1234567" }] }, expected: "any.0.cnpjRoot must be the first 8 digits of a CNPJ" },
    { name: "a five-digit MCC", input: { any: [{ mcc: "12345" }] }, expected: "any.0.mcc must be 1 to 4 digits" },
    { name: "text that normalizes to nothing", input: { any: [{ text: "LTDA" }] }, expected: "any.0.text must contain a word once accents, case and legal suffixes like LTDA are set aside" },
    { name: "a payment method with a space", input: { any: [{ paymentMethod: "PIX X" }] }, expected: "any.0.paymentMethod must be 1 to 20 letters or underscores, such as PIX" },
    { name: "an empty account id", input: { any: [{ accountId: "" }] }, expected: "any.0.accountId Too small: expected string to have >=1 characters" },
    { name: "an unknown account type", input: { any: [{ accountType: "SAVINGS" }] }, expected: 'any.0.accountType Invalid option: expected one of "BANK"|"CREDIT"|"INVESTMENT"|"LOAN"' },
    { name: "an empty amount", input: { any: [{ amount: {} }] }, expected: "any.0.amount must have minAmountCents, maxAmountCents or both" },
    { name: "an inverted amount", input: { any: [{ amount: { minAmountCents: 10, maxAmountCents: 5 } }] }, expected: "any.0.amount must not have minAmountCents above maxAmountCents" },
    { name: "a fractional amount", input: { any: [{ amount: { minAmountCents: 1.5 } }] }, expected: "any.0.amount.minAmountCents Invalid input: expected int, received number" },
    { name: "an unknown key in an amount", input: { any: [{ amount: { min: 1 } }] }, expected: 'any.0.amount Unrecognized key: "min"' },
    { name: "a five-digit card number", input: { any: [{ cardLastFour: "12345" }] }, expected: 'any.0.cardLastFour must be the last 4 digits of a card, or "none" for rows without a card number' },
    { name: "a card number with a letter", input: { any: [{ cardLastFour: "12a4" }] }, expected: 'any.0.cardLastFour must be the last 4 digits of a card, or "none" for rows without a card number' },
    { name: "a blank card name", input: { any: [{ card: "  " }] }, expected: "any.0.card must be the name of a card saved with saveCard" },
    { name: "a malformed card id", input: { any: [{ cardId: "card_XYZ" }] }, expected: "any.0.cardId must be a card id like card_0123456789ab, as listCards shows it" },
    { name: "an empty rule", input: { any: [{}] }, expected: "any.0 must have at least one condition" },
    { name: "an empty exclude rule", input: { any: [{ text: "x" }], exclude: [{}] }, expected: "exclude.0 must have at least one condition" },
    { name: "an unknown condition", input: { any: [{ regexp: "x" }] }, expected: 'any.0 Unrecognized key: "regexp"' },
    { name: "an unknown top-level key", input: { any: [{ text: "x" }], all: [] }, expected: 'input Unrecognized key: "all"' },
    { name: "no rules", input: { any: [] }, expected: "any Too small: expected array to have >=1 items" },
    { name: "a missing any", input: { exclude: [{ text: "x" }] }, expected: "any Invalid input: expected array, received undefined" },
    { name: "21 rules", input: { any: Array.from({ length: 21 }, () => ({ text: "x" })) }, expected: "any Too big: expected array to have <=20 items" },
    { name: "21 excludes", input: { any: [{ text: "x" }], exclude: Array.from({ length: 21 }, () => ({ text: "x" })) }, expected: "exclude Too big: expected array to have <=20 items" },
  ];

  for (const { name, input, expected } of REFUSALS) {
    it(`refuses ${name}`, () => {
      assert.equal(firstIssue(input).replace(/^ /u, "input "), expected);
    });
  }
});
