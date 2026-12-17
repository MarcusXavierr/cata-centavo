/**
 * The regex policy of a `match` (ADR-0015). The server is one event loop, so
 * one pattern that backtracks catastrophically freezes every tool. A pattern
 * is refused when it is long, uses a backreference or a lookaround, repeats
 * a group that already holds a quantifier (`(a+)+`), or chains more than
 * three variable repeats (`.*.*.*.*`). Overlapping alternation such as
 * `(a|a)*` is not caught; the ADR records the gap.
 */

export const MAX_REGEX_LENGTH = 200;

const FLAGS = "iu";
const REFUSED = "which is refused because it can make a search hang";
const BACKREFERENCE = `uses a backreference, ${REFUSED}`;
const LOOKAROUND = `uses a lookaround, ${REFUSED}`;
const NESTED = `uses a nested quantifier such as (a+)+, ${REFUSED}`;
const MAX_VARIABLE_REPEATS = 3;
const TOO_MANY = `uses more than ${String(MAX_VARIABLE_REPEATS)} variable repeats (*, +, ? or {n,m}), ${REFUSED}`;
const MEMO_LIMIT = 256;

type Token =
  | { readonly kind: "escape"; readonly text: string }
  | { readonly kind: "class" | "close" | "char" }
  | { readonly kind: "open"; readonly lookaround: boolean }
  | { readonly kind: "quantifier"; readonly repeats: boolean; readonly variable: boolean };

/** Why a pattern is refused, or `null` when it is accepted. */
export function regexProblem(pattern: string): string | null {
  if (pattern.length > MAX_REGEX_LENGTH) {
    return `is longer than ${String(MAX_REGEX_LENGTH)} characters`;
  }
  const compileError = compileProblem(pattern);
  if (compileError !== null) {
    return compileError;
  }
  return shapeProblem(tokenize(pattern));
}

function compileProblem(pattern: string): string | null {
  try {
    new RegExp(pattern, FLAGS);
    return null;
  } catch (error) {
    return `does not compile: ${(error as Error).message}`;
  }
}

function shapeProblem(tokens: readonly Token[]): string | null {
  if (tokens.some(isBackreference)) {
    return BACKREFERENCE;
  }
  if (tokens.some((token) => token.kind === "open" && token.lookaround)) {
    return LOOKAROUND;
  }
  if (hasNestedQuantifier(tokens)) {
    return NESTED;
  }
  if (variableRepeats(tokens) > MAX_VARIABLE_REPEATS) {
    return TOO_MANY;
  }
  return null;
}

/**
 * Each variable repeat multiplies the ways a failing match can split the
 * text: `.*.*.*.*.*.*#` takes seconds on one description, and `a?` chained
 * grows exponentially. A `?` right after a quantifier only makes it lazy.
 */
function variableRepeats(tokens: readonly Token[]): number {
  return tokens.filter((token, index) => token.kind === "quantifier" && token.variable && tokens[index - 1]?.kind !== "quantifier").length;
}

function isBackreference(token: Token): boolean {
  return token.kind === "escape" && /^\\(?:[1-9]|k)$/u.test(token.text);
}

/**
 * A group repeated by `*`, `+`, `{n,}`, `{n,m}` (m > 1) or `{n}` (n > 1) that
 * holds a quantifier of any kind, at any depth.
 */
function hasNestedQuantifier(tokens: readonly Token[]): boolean {
  const open: boolean[] = [];
  return tokens.some((token, index) => {
    if (token.kind === "open") {
      open.push(false);
    }
    if (token.kind === "quantifier") {
      markQuantified(open);
    }
    if (token.kind !== "close") {
      return false;
    }
    const quantified = open.pop() === true;
    if (quantified) {
      markQuantified(open);
    }
    return quantified && repeats(tokens[index + 1]);
  });
}

function markQuantified(open: boolean[]): void {
  if (open.length > 0) {
    open[open.length - 1] = true;
  }
}

function repeats(token: Token | undefined): boolean {
  return token?.kind === "quantifier" && token.repeats;
}

/**
 * Splits a pattern that already compiled with `u` into the tokens the checks
 * read. The `u` flag is what keeps this small: a lone `{` or an unknown escape
 * is a syntax error there, so every `{` is a quantifier.
 */
function tokenize(pattern: string): readonly Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < pattern.length) {
    const read = readToken(pattern, index);
    tokens.push(read.token);
    index = read.next;
  }
  return tokens;
}

type Read = { readonly token: Token; readonly next: number };

const READERS: ReadonlyMap<string, (pattern: string, index: number) => Read> = new Map([
  ["\\", readEscape],
  ["[", readClass],
  ["(", readOpen],
  [")", (_pattern: string, index: number): Read => ({ token: { kind: "close" }, next: index + 1 })],
  ["{", readBraces],
  ["*", repeating],
  ["+", repeating],
  ["?", (_pattern: string, index: number): Read => ({ token: { kind: "quantifier", repeats: false, variable: true }, next: index + 1 })],
]);

function readToken(pattern: string, index: number): Read {
  const reader = READERS.get(pattern.charAt(index));
  if (reader === undefined) {
    return { token: { kind: "char" }, next: index + 1 };
  }
  return reader(pattern, index);
}

function repeating(_pattern: string, index: number): Read {
  return { token: { kind: "quantifier", repeats: true, variable: true }, next: index + 1 };
}

/** `\u{…}`, `\p{…}` and `\P{…}` carry braces that are not a quantifier. */
function readEscape(pattern: string, index: number): Read {
  const text = pattern.slice(index, index + 2);
  let next = index + 2;
  if (/^\\[upP]$/u.test(text) && pattern.charAt(next) === "{") {
    next = pattern.indexOf("}", next) + 1;
  }
  return { token: { kind: "escape", text }, next };
}

/** Inside a class nothing is a group or a quantifier; `]` right after `[` or `[^` closes an empty class in JS. */
function readClass(pattern: string, index: number): Read {
  let next = index + 1;
  while (pattern.charAt(next) !== "]") {
    next += escapeWidth(pattern, next);
  }
  return { token: { kind: "class" }, next: next + 1 };
}

function escapeWidth(pattern: string, index: number): number {
  if (pattern.charAt(index) === "\\") {
    return 2;
  }
  return 1;
}

const LOOKAROUNDS: readonly string[] = ["(?=", "(?!", "(?<=", "(?<!"];

/** Skips the group's prefix (`?:`, `?=`, `?<name>`…) so its `?` is not read as a quantifier. */
function readOpen(pattern: string, index: number): Read {
  const lookaround = LOOKAROUNDS.some((prefix) => pattern.startsWith(prefix, index));
  if (pattern.charAt(index + 1) !== "?") {
    return { token: { kind: "open", lookaround }, next: index + 1 };
  }
  return { token: { kind: "open", lookaround }, next: prefixEnd(pattern, index + 2) };
}

function prefixEnd(pattern: string, index: number): number {
  if (pattern.startsWith("<=", index) || pattern.startsWith("<!", index)) {
    return index + 2;
  }
  if (pattern.charAt(index) === "<") {
    return pattern.indexOf(">", index) + 1;
  }
  return index + 1;
}

function readBraces(pattern: string, index: number): Read {
  const end = pattern.indexOf("}", index);
  const [low = "", high] = pattern.slice(index + 1, end).split(",");
  const lower = Number(low);
  let upper = lower;
  if (high !== undefined) {
    upper = Number(high || Number.POSITIVE_INFINITY);
  }
  return { token: { kind: "quantifier", repeats: upper > 1, variable: upper > lower }, next: end + 1 };
}

const memo = new Map<string, RegExp>();

/**
 * The compiled form `match_regexp` runs: accents stripped from the pattern,
 * because `description_norm` has none, case ignored. Compiled once per
 * pattern and process. Throws on a pattern the policy refuses, so one that
 * reaches SQL without passing the boundary (a stored one, say) fails loudly
 * instead of running.
 */
export function compileMatchRegex(pattern: string): RegExp {
  const known = memo.get(pattern);
  if (known !== undefined) {
    return known;
  }
  const problem = regexProblem(pattern);
  if (problem !== null) {
    throw new Error(`Refused regex ${JSON.stringify(pattern)}: ${problem}`);
  }
  if (memo.size >= MEMO_LIMIT) {
    memo.clear();
  }
  const compiled = new RegExp(pattern.normalize("NFD").replace(/[\u0300-\u036f]/gu, ""), FLAGS);
  memo.set(pattern, compiled);
  return compiled;
}
