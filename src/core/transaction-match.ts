import type { AccountType } from "./account.ts";
import { isDocument } from "./counterparty.ts";
import { normalizeDescription } from "./description.ts";
import { nameKey } from "./name-key.ts";
import type { TaxonomyId } from "./taxonomy-tree.ts";

/**
 * A structured selection of transactions: the rows any rule catches, minus the
 * rows any exclude rule catches. A rule is an object whose keys are conditions,
 * all of which must hold (ADR-0015). Spending groups persist exactly this
 * object, so its shape is the wire contract.
 */
export type TransactionMatch = {
  readonly any: readonly MatchRule[];
  readonly exclude?: readonly MatchRule[];
};

/** A signed amount range, negative being money out, like the top-level filters. */
export type AmountRange = {
  readonly minAmountCents?: number | undefined;
  readonly maxAmountCents?: number | undefined;
};

/** The value each condition kind takes. One value per kind and rule; OR across values means more rules. */
export type ConditionValues = {
  readonly category: TaxonomyId | "none";
  readonly document: string;
  readonly cnpjRoot: string;
  readonly text: string;
  readonly regex: string;
  readonly accountId: string;
  readonly accountType: AccountType;
  readonly paymentMethod: string;
  readonly mcc: string;
  readonly amount: AmountRange;
  /** A card's last 4 digits, or `"none"` for rows without a card number (ADR-0023). */
  readonly cardLastFour: string;
  /** The folded name of a card the user saved, resolved to its numbers when the query runs (ADR-0023). */
  readonly card: string;
  /** The id of a card the user saved, resolved like `card`. */
  readonly cardId: string;
};

export type MatchRule = { readonly [Kind in ConditionKind]?: ConditionValues[Kind] };

/** The condition kinds in their canonical order, the one the SQL flag columns and `evaluateFlags` share. */
export const CONDITION_KINDS = [
  "category", "document", "cnpjRoot", "text", "regex", "accountId", "accountType", "paymentMethod", "mcc", "amount", "cardLastFour", "card", "cardId",
] as const;

export type ConditionKind = (typeof CONDITION_KINDS)[number];

export const MAX_RULES = 20;
export const MAX_EXCLUDES = 20;

/** A rule as the boundary parses it: a condition may be present as `undefined`. */
export type RawMatchRule = { readonly [Kind in ConditionKind]?: ConditionValues[Kind] | undefined };

export type RawTransactionMatch = {
  readonly any: readonly RawMatchRule[];
  readonly exclude?: readonly RawMatchRule[] | undefined;
};

const PUNCTUATION = /[.\-/\s]/gu;
const DIGITS = /^\d+$/u;
const MCC = /^\d{1,4}$/u;
const CARD_LAST_FOUR = /^\d{4}$/u;
const CARD_ID = /^card_[0-9a-f]{12}$/u;

/** The `cardLastFour` value that selects rows without a card number, like `category: "none"`. */
export const NO_CARD = "none";
const PAYMENT_METHOD = /^[A-Za-z_]{1,20}$/u;
const CNPJ_ROOT_LENGTH = 8;

/** Each text kind's canonical form, the one the cache stores, so SQL compares like with like. */
const NORMALIZERS: ReadonlyMap<ConditionKind, (value: string) => string> = new Map<ConditionKind, (value: string) => string>([
  ["document", (value: string) => digitsOf(value)],
  ["cnpjRoot", (value: string) => digitsOf(value)],
  ["text", (value: string) => normalizeDescription(value)],
  ["paymentMethod", (value: string) => value.toUpperCase()],
  ["mcc", (value: string) => value.replace(/^0+(?=\d)/u, "")],
  ["cardLastFour", cardLastFourOf],
  ["card", nameKey],
]);

/**
 * The canonical form of a match: documents as digits, payment methods in
 * uppercase, MCCs without leading zeros (the cache stores `"742"`), text as
 * `normalizeDescription` writes it, card names folded like saved names, card
 * numbers as digits. Absent conditions and an empty exclude
 * list are dropped, so two spellings of one match compare equal.
 */
export function normalizeMatch(raw: RawTransactionMatch): TransactionMatch {
  const any = raw.any.map(normalizeRule);
  const exclude = (raw.exclude ?? []).map(normalizeRule);
  if (exclude.length === 0) {
    return { any };
  }
  return { any, exclude };
}

function normalizeRule(rule: RawMatchRule): MatchRule {
  const normalized: Record<string, unknown> = {};
  for (const kind of CONDITION_KINDS) {
    const value = rule[kind];
    if (value !== undefined) {
      normalized[kind] = normalizeValue(kind, value);
    }
  }
  return normalized as MatchRule;
}

function normalizeValue(kind: ConditionKind, value: unknown): unknown {
  const normalizer = NORMALIZERS.get(kind);
  if (normalizer === undefined || typeof value !== "string") {
    return value;
  }
  return normalizer(value);
}

function digitsOf(value: string): string {
  return value.replace(PUNCTUATION, "");
}

function cardLastFourOf(value: string): string {
  if (value === NO_CARD) {
    return value;
  }
  return digitsOf(value);
}

export function documentProblem(value: string): string | null {
  const digits = digitsOf(value);
  if (DIGITS.test(digits) && isDocument(digits)) {
    return null;
  }
  return "must be a CPF (11 digits) or a CNPJ (14 digits)";
}

export function cnpjRootProblem(value: string): string | null {
  const digits = digitsOf(value);
  if (DIGITS.test(digits) && digits.length === CNPJ_ROOT_LENGTH) {
    return null;
  }
  return "must be the first 8 digits of a CNPJ";
}

/** Empty after normalizing would match every row, the same reason `search` refuses it. */
export function textProblem(value: string): string | null {
  if (normalizeDescription(value) !== "") {
    return null;
  }
  return "must contain a word once accents, case and legal suffixes like LTDA are set aside";
}

export function mccProblem(value: string): string | null {
  if (MCC.test(value)) {
    return null;
  }
  return "must be 1 to 4 digits";
}

export function paymentMethodProblem(value: string): string | null {
  if (PAYMENT_METHOD.test(value)) {
    return null;
  }
  return "must be 1 to 20 letters or underscores, such as PIX";
}

export function cardLastFourProblem(value: string): string | null {
  if (value === NO_CARD || CARD_LAST_FOUR.test(digitsOf(value))) {
    return null;
  }
  return 'must be the last 4 digits of a card, or "none" for rows without a card number';
}

/** A name that folds to nothing could never be a saved card's. */
export function cardNameProblem(value: string): string | null {
  if (nameKey(value) !== "") {
    return null;
  }
  return "must be the name of a card saved with saveCard";
}

export function cardIdProblem(value: string): string | null {
  if (CARD_ID.test(value)) {
    return null;
  }
  return "must be a card id like card_0123456789ab, as listCards shows it";
}

export function amountProblem(range: AmountRange): string | null {
  const { minAmountCents, maxAmountCents } = range;
  if (minAmountCents === undefined && maxAmountCents === undefined) {
    return "must have minAmountCents, maxAmountCents or both";
  }
  if (minAmountCents !== undefined && maxAmountCents !== undefined && minAmountCents > maxAmountCents) {
    return "must not have minAmountCents above maxAmountCents";
  }
  return null;
}

/** Where one condition sits: which list, which rule, which kind. */
export type ConditionSlot = {
  readonly part: "any" | "exclude";
  readonly rule: number;
  readonly kind: ConditionKind;
};

/**
 * Every condition of a match in one fixed order: the `any` rules, then the
 * excludes, each rule's conditions in `CONDITION_KINDS` order. The SQL flag
 * columns and `evaluateFlags` both follow it, so flag `i` means the same
 * condition on both sides.
 */
export function conditionLayout(match: TransactionMatch): readonly ConditionSlot[] {
  return [...partLayout("any", match.any), ...partLayout("exclude", match.exclude ?? [])];
}

function partLayout(part: ConditionSlot["part"], rules: readonly MatchRule[]): readonly ConditionSlot[] {
  return rules.flatMap((rule, index) => CONDITION_KINDS
    .filter((kind) => rule[kind] !== undefined)
    .map((kind) => ({ part, rule: index, kind })));
}

/** How one row fares against a match, from its per-condition flags. */
export type MatchVerdict = {
  /** Caught by a rule and removed by no exclude. */
  readonly matched: boolean;
  /** The `any` rules whose conditions all hold. */
  readonly caughtBy: readonly number[];
  /** The exclude rules whose conditions all hold. */
  readonly excludedBy: readonly number[];
  /** The `any` rules of two or more conditions that hold in part, with the conditions that failed. */
  readonly partialOf: readonly { readonly rule: number; readonly missing: readonly ConditionKind[] }[];
};

type RuleFlags = { readonly part: ConditionSlot["part"]; readonly rule: number; readonly met: ConditionKind[]; readonly missing: ConditionKind[] };

/**
 * Combines the flags SQL computed, one per slot of `layout`, the way the SQL
 * filter does: OR over the rules, AND inside a rule, minus the excludes. It
 * never evaluates a condition itself; each condition's meaning lives in SQL.
 */
export function evaluateFlags(layout: readonly ConditionSlot[], flags: readonly boolean[]): MatchVerdict {
  const rules = [...tallyRules(layout, flags).values()];
  const anyRules = rules.filter((rule) => rule.part === "any");
  const caughtBy = whole(anyRules);
  const excludedBy = whole(rules.filter((rule) => rule.part === "exclude"));
  const partialOf = anyRules
    .filter((rule) => rule.met.length > 0 && rule.missing.length > 0)
    .map((rule) => ({ rule: rule.rule, missing: rule.missing }));
  return { matched: caughtBy.length > 0 && excludedBy.length === 0, caughtBy, excludedBy, partialOf };
}

function tallyRules(layout: readonly ConditionSlot[], flags: readonly boolean[]): ReadonlyMap<string, RuleFlags> {
  const rules = new Map<string, RuleFlags>();
  layout.forEach((slot, index) => {
    const key = `${slot.part}:${String(slot.rule)}`;
    let rule = rules.get(key);
    if (rule === undefined) {
      rule = { part: slot.part, rule: slot.rule, met: [], missing: [] };
      rules.set(key, rule);
    }
    if (flags[index] === true) {
      rule.met.push(slot.kind);
    } else {
      rule.missing.push(slot.kind);
    }
  });
  return rules;
}

function whole(rules: readonly RuleFlags[]): readonly number[] {
  return rules.filter((rule) => rule.missing.length === 0).map((rule) => rule.rule);
}
