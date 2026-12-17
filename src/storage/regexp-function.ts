import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import { compileMatchRegex } from "../core/match-regex.ts";

/** The SQL name of the regex test a `match` compiles to; not `regexp`, so nobody reads it as SQLite's `REGEXP` operator. */
export const MATCH_REGEXP = "match_regexp";

/**
 * Registers `match_regexp(pattern, text)` on the connection: `1` when the
 * pattern matches, `0` otherwise (`node:sqlite` refuses a boolean). The
 * pattern goes through `compileMatchRegex`, so it is compiled once and a
 * pattern the policy refuses fails the query. Registering twice on one
 * connection replaces the function with an identical one.
 */
export function registerMatchFunctions(db: DatabaseSync): void {
  db.function(MATCH_REGEXP, { deterministic: true }, matchRegexp);
}

/** `description_norm` is `NOT NULL`, so the text is always a string. */
function matchRegexp(pattern: SQLOutputValue, text: SQLOutputValue): number {
  return Number(compileMatchRegex(String(pattern)).test(String(text)));
}
