import { z } from "zod";

import { ACCOUNT_TYPES } from "../../core/account.ts";
import { regexProblem } from "../../core/match-regex.ts";
import { isCategoryFilterValue } from "../../core/taxonomy.ts";
import {
  amountProblem,
  cardIdProblem,
  cardLastFourProblem,
  cardNameProblem,
  cnpjRootProblem,
  documentProblem,
  MAX_EXCLUDES,
  MAX_RULES,
  mccProblem,
  paymentMethodProblem,
  textProblem,
} from "../../core/transaction-match.ts";

/** A string condition checked by its core validator, whose answer becomes the issue's message. */
function checked(problemOf: (value: string) => string | null) {
  return z.string().superRefine((value, context) => {
    const problem = problemOf(value);
    if (problem !== null) {
      context.addIssue({ code: "custom", message: problem });
    }
  });
}

const amountInput = z.strictObject({
  minAmountCents: z.number().int().optional(),
  maxAmountCents: z.number().int().optional(),
}).superRefine((range, context) => {
  const problem = amountProblem(range);
  if (problem !== null) {
    context.addIssue({ code: "custom", message: problem });
  }
});

/**
 * One rule: its keys are conditions, all of which must hold. Strict, because
 * a misspelt condition silently ignored would widen the match.
 */
const ruleInput = z.strictObject({
  category: z.string().refine(isCategoryFilterValue, 'must be a category id from the tree, or "none" for uncategorized').optional(),
  document: checked(documentProblem).optional(),
  cnpjRoot: checked(cnpjRootProblem).optional(),
  text: checked(textProblem).optional(),
  regex: checked(regexProblem).optional(),
  accountId: z.string().min(1).optional(),
  accountType: z.enum([ACCOUNT_TYPES.bank, ACCOUNT_TYPES.credit, ACCOUNT_TYPES.investment, ACCOUNT_TYPES.loan]).optional(),
  paymentMethod: checked(paymentMethodProblem).optional(),
  mcc: checked(mccProblem).optional(),
  amount: amountInput.optional(),
  cardLastFour: checked(cardLastFourProblem).optional(),
  card: checked(cardNameProblem).optional(),
  cardId: checked(cardIdProblem).optional(),
}).refine((rule) => Object.values(rule).some((value) => value !== undefined), "must have at least one condition");

/** The `match` filter as the tools accept it; every issue's path names the offending condition. */
export const matchInput = z.strictObject({
  any: z.array(ruleInput).min(1).max(MAX_RULES),
  exclude: z.array(ruleInput).max(MAX_EXCLUDES).optional(),
});

/** The `when` bullet the totalling tools share. */
export const MATCH_USE_WHEN = "- You need a total that one filter cannot express (delivery is a subcategory plus iFood paid by PIX minus iFood Mercado), by passing `match`.";

/** How `match` works, worded once so every tool that takes it says the same thing. */
export const MATCH_DESCRIPTION = "`match` selects rows with rules: `{ \"any\": [rule, …], \"exclude\": [rule, …] }`. A row is kept when any rule in `any` catches it and no rule in `exclude` does. A rule is an object whose keys are conditions, and all of them must hold, so `{ \"regex\": \"ifood\", \"paymentMethod\": \"PIX\" }` means iFood paid by PIX. The conditions are `category` (any category id, or `\"none\"`), `document` (a CPF or CNPJ), `cnpjRoot` (the first 8 digits of a CNPJ, which catches every branch of a company), `text` (part of the description), `regex`, `accountId`, `accountType`, `paymentMethod` (such as `PIX`), `mcc`, `amount` (`{ minAmountCents, maxAmountCents }`, negative for money out), `cardLastFour`, `card` (the name of a card saved with `saveCard`, covering every number saved under it) and `cardId` (that card's id from `listCards`). One value per condition; for two values, write two rules. `cardLastFour` is a card's last 4 digits, or `\"none\"` for rows without a card number, which also catches every checking-account row; pair it with `accountId` to pin one card. A `card` or `cardId` that no saved card has is refused. `match` is ANDed with every other filter. `paymentMethod`, `document` and `cnpjRoot` only exist on bank rows and `mcc` only on card purchases, so a condition on them never catches the other kind. `text` and `regex` read the cleaned-up description (uppercase, no accents, without `PAG*`-style prefixes, `LTDA`-style suffixes or `03/12` instalment markers), and case and accents do not matter. A regex is at most 200 characters, and backreferences, lookarounds, nested quantifiers such as `(a+)+` and more than three variable repeats (`*`, `+`, `?`, `{n,m}`) are refused.";
