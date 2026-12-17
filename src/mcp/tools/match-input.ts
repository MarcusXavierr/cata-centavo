import { z } from "zod";

import { ACCOUNT_TYPES } from "../../core/account.ts";
import { regexProblem } from "../../core/match-regex.ts";
import { isCategoryFilterValue } from "../../core/taxonomy.ts";
import {
  amountProblem,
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
}).refine((rule) => Object.values(rule).some((value) => value !== undefined), "must have at least one condition");

/** The `match` filter as the tools accept it; every issue's path names the offending condition. */
export const matchInput = z.strictObject({
  any: z.array(ruleInput).min(1).max(MAX_RULES),
  exclude: z.array(ruleInput).max(MAX_EXCLUDES).optional(),
});
