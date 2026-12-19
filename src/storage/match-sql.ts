import type { ConditionKind, ConditionValues, MatchRule, TransactionMatch } from "../core/transaction-match.ts";
import { CONDITION_KINDS, NO_CARD } from "../core/transaction-match.ts";
import { categoryCondition } from "./category-filter.ts";
import { MATCH_REGEXP } from "./regexp-function.ts";

/** A piece of SQL and the parameters it binds, in order. */
export type SqlFragment = { readonly sql: string; readonly parameters: readonly (string | number)[] };

type ConditionSql = { readonly [Kind in ConditionKind]: (value: ConditionValues[Kind]) => SqlFragment };

/**
 * What each condition means, in SQL over the derived row (outside the CTE, so
 * a category compares the derived value). The only place a condition is
 * defined: the preview reads these same fragments back as flags. `card` and
 * `cardId` read the user's named cards when the query runs, so a saved group
 * catches a number added to its card with no rewrite (ADR-0023).
 */
const CONDITION_SQL: ConditionSql = {
  category: (value) => categoryCondition([value]),
  document: (value) => ({ sql: "document = ?", parameters: [value] }),
  cnpjRoot: (value) => ({ sql: "length(document) = 14 AND substr(document, 1, 8) = ?", parameters: [value] }),
  text: (value) => ({ sql: "instr(description_norm, ?) > 0", parameters: [value] }),
  regex: (value) => ({ sql: `${MATCH_REGEXP}(?, description_norm) = 1`, parameters: [value] }),
  accountId: (value) => ({ sql: "account_id = ?", parameters: [value] }),
  accountType: (value) => ({ sql: "account_type = ?", parameters: [value] }),
  paymentMethod: (value) => ({ sql: "payment_method = ?", parameters: [value] }),
  mcc: (value) => ({ sql: "mcc = ?", parameters: [value] }),
  amount: amountSql,
  cardLastFour: cardLastFourSql,
  card: (value) => ({ sql: `EXISTS (SELECT 1 FROM userdata.named_card_members m JOIN userdata.named_cards c ON c.id = m.card_id WHERE c.name_key = ? AND ${MEMBER_OF_ROW})`, parameters: [value] }),
  cardId: (value) => ({ sql: `EXISTS (SELECT 1 FROM userdata.named_card_members m WHERE m.card_id = ? AND ${MEMBER_OF_ROW})`, parameters: [value] }),
};

/**
 * A named card's member matching the row. The outer columns are qualified,
 * because `m` has an `account_id` too: unqualified, it would compare `m` with
 * itself and catch every row. So every query that applies a `match` must
 * select `FROM derived`.
 */
const MEMBER_OF_ROW = "m.account_id = derived.account_id AND m.last_four = derived.card_last_four";

function cardLastFourSql(value: ConditionValues["cardLastFour"]): SqlFragment {
  if (value === NO_CARD) {
    return { sql: "card_last_four IS NULL", parameters: [] };
  }
  return { sql: "card_last_four = ?", parameters: [value] };
}

function amountSql(range: ConditionValues["amount"]): SqlFragment {
  const clauses: string[] = [];
  const parameters: number[] = [];
  if (range.minAmountCents !== undefined) {
    clauses.push("amount_cents >= ?");
    parameters.push(range.minAmountCents);
  }
  if (range.maxAmountCents !== undefined) {
    clauses.push("amount_cents <= ?");
    parameters.push(range.maxAmountCents);
  }
  return { sql: clauses.join(" AND "), parameters };
}

/**
 * One condition as `0` or `1`, never `NULL`. A bank row has no MCC and a card
 * row no payment method, so a bare comparison is `NULL` there, and
 * `NOT (payment_method = 'PIX')` would drop every card row from an exclusion.
 */
function conditionSql<Kind extends ConditionKind>(kind: Kind, value: ConditionValues[Kind]): SqlFragment {
  const fragment = CONDITION_SQL[kind](value);
  return { sql: `COALESCE((${fragment.sql}), 0)`, parameters: fragment.parameters };
}

/** A rule's conditions in `CONDITION_KINDS` order, the order `conditionLayout` gives them. */
export function ruleFragments(rule: MatchRule): readonly SqlFragment[] {
  return CONDITION_KINDS.flatMap((kind) => presentFragment(rule, kind));
}

function presentFragment<Kind extends ConditionKind>(rule: MatchRule, kind: Kind): readonly SqlFragment[] {
  const value = rule[kind];
  if (value === undefined) {
    return [];
  }
  return [conditionSql(kind, value)];
}

/** The rows any rule catches and no exclude rule catches: `(r0 OR r1 …) AND NOT (e0 OR …)`. */
export function matchCondition(match: TransactionMatch): SqlFragment {
  const caught = anyOf(match.any);
  const exclude = match.exclude ?? [];
  if (exclude.length === 0) {
    return caught;
  }
  const excluded = anyOf(exclude);
  return { sql: `${caught.sql} AND NOT ${excluded.sql}`, parameters: [...caught.parameters, ...excluded.parameters] };
}

function anyOf(rules: readonly MatchRule[]): SqlFragment {
  return joined(rules.map((rule) => joined(ruleFragments(rule), " AND ")), " OR ");
}

function joined(fragments: readonly SqlFragment[], operator: string): SqlFragment {
  return {
    sql: `(${fragments.map((fragment) => fragment.sql).join(operator)})`,
    parameters: fragments.flatMap((fragment) => fragment.parameters),
  };
}

/** The prefix of the flag columns `matchFlags` selects, numbered in `conditionLayout` order. */
export const FLAG_COLUMN = "match_flag_";

/**
 * One `0`/`1` column per condition of `match`, in `conditionLayout` order, and
 * the condition that keeps a row when any condition of an `any` rule holds.
 * The preview combines these flags in JS; the conditions themselves are the
 * same fragments `matchCondition` uses.
 */
export type MatchFlags = {
  readonly select: string;
  readonly anyCondition: string;
  readonly parameters: readonly (string | number)[];
  readonly count: number;
};

export function matchFlags(match: TransactionMatch): MatchFlags {
  const caught = match.any.flatMap(ruleFragments);
  const fragments = [...caught, ...(match.exclude ?? []).flatMap(ruleFragments)];
  return {
    select: fragments.map((fragment, index) => `${fragment.sql} AS ${FLAG_COLUMN}${String(index)}`).join(", "),
    anyCondition: `(${caught.map((_fragment, index) => `${FLAG_COLUMN}${String(index)}`).join(" OR ")})`,
    parameters: fragments.flatMap((fragment) => fragment.parameters),
    count: fragments.length,
  };
}
