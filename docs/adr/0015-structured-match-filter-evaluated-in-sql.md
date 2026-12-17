---
status: accepted
date: 2026-12-16
decision-makers: Marcus Xavier
---

# Select transactions with a structured `match` (OR of AND-rules, minus exclusions) compiled to SQL, with regex as a registered function under a safety policy (refines 0003)

## Context and Problem Statement

The transaction tools filter with flat fields: a date range, `categories`, an amount range, an account type and one `search` term (ADR-0003). Every field is ANDed with the others. That cannot say what people actually mean by "delivery": the delivery subcategory, plus iFood and Rappi wherever they were filed, plus iFood paid by PIX, minus iFood Mercado, which is groceries. "The car" and "Uber and 99" have the same shape.

Spending groups (#45) will store one such selection and report on it every month, so the selection is a stored contract, not a one-off query. The question is what shape it takes and where it runs.

## Decision Drivers

* One object that an agent can test with a preview and then save unchanged.
* `listTransactions` pages with SQL `LIMIT` and a keyset cursor, and `summarizeTransactions` must still equal the sum of the listed rows. Both have to hold by construction, not by care.
* The package installs with `npx` and has no native dependency, so SQLite cannot be given a regex extension.
* The server is one event loop. One regex that backtracks catastrophically freezes every tool, not just the one that ran it.

## Considered Options

Rule shape:

* (a) A rule is an object whose keys are conditions, all ANDed (chosen)
* (b) `{ all: [...] }` plus a loose-condition shortcut
* (c) Only `{ all: [...] }`

Evaluation:

* (d) SQL, with regex as a function registered on the connection (chosen)
* (e) Everything in JS over the range's rows

Regex safety:

* (f) Length limit, refuse backreferences, lookarounds, nested quantifiers and long chains of repeats, compile once (chosen)
* (g) Length limit only
* (h) V8's linear-time regex engine

## Decision Outcome

Chosen options: (a), (d) and (f).

`match` is `{ "any": [rule, …], "exclude": [rule, …] }`. A row is selected when any rule in `any` catches it and no rule in `exclude` does. A rule is a strict object whose keys are conditions, all ANDed: `category`, `document`, `cnpjRoot`, `text`, `regex`, `accountId`, `accountType`, `paymentMethod`, `mcc` and `amount`. One value per condition; two values are two rules. Unknown keys and empty rules are refused, because ignoring a misspelt condition would widen the match. `any` takes 1 to 20 rules and `exclude` up to 20. The object is normalized once at the boundary (documents as digits, payment methods in uppercase, MCCs without leading zeros, text as `normalizeDescription` writes it), and the type lives in `src/core/transaction-match.ts` so #45 can store exactly it.

`match` is ANDed with every other filter of `listTransactions`, `summarizeTransactions` and `compareSpending`. It compiles to SQL outside the CTE, next to the category filter, because a condition can compare a derived category, and before `ORDER BY` and `LIMIT`, so paging stays in SQL. Every condition fragment is wrapped in `COALESCE((…), 0)`: a bank row has no MCC and a card row has no payment method, so a bare `NOT (payment_method = 'PIX')` is `NULL` on a card row and an exclusion would drop it.

`regex` runs through `match_regexp(pattern, description_norm)`, registered with `DatabaseSync.function`, returning `1` or `0`. A pattern is at most 200 characters and must compile with the `i` and `u` flags. It is refused if it uses a backreference (`\1`, `\k<name>`), a lookaround, a group that holds a quantifier and is itself repeated by `*`, `+`, `{n,}`, `{n,m}` with m > 1 or `{n}` with n > 1 (`(a+)+`, `(\d+){3}`), or more than three variable repeats (`*`, `+`, `?`, `{n,}`, `{n,m}` with m > n; a lazy `?` is not counted). Adjacent repeats need no nesting to backtrack: `.*.*.*.*.*.*#` is thirteen characters and takes seconds on one description, and chained `a?` grows exponentially. Accents are stripped from the pattern, which then runs case-insensitively against the normalized description. Each pattern is compiled once per process. The SQL function checks the policy again, so a stored pattern that a later, stricter policy refuses fails the query instead of running.

### Consequences

* Good, because OR and exclusions now work in every read tool, not only in a future group feature.
* Good, because paging and `summarize == Σ list` agree by construction: the match is one more SQL condition before `LIMIT`.
* Good, because each condition's meaning lives in one place, its SQL fragment. The preview (ADR-0016) reads the same fragments back as flags.
* Bad, because there are two combiners, the SQL one for reads and a JS one over SQL-computed flags for the preview, and only an equivalence test keeps them equal.
* Bad, because overlapping alternation such as `(a|a)*` is not caught. It can still backtrack exponentially; the 200-character limit and the short normalized descriptions bound the damage but do not remove it.
* Bad, because three broad repeats in a row (`.*.*.*x`) are still accepted and cost a few milliseconds per row on a long description, so a slow pattern can make one call take seconds, though not hang.
* Bad, because some legitimate patterns are refused, `(\d{2}/)+` and `\w+\s*\w+\s*` among them.
* Bad, because regex and text only see the normalized description. Acquirer prefixes such as `PAG*`, legal suffixes such as `LTDA` and instalment markers such as `03/12` are invisible to them.
* Bad, because `paymentMethod`, `document` and `cnpjRoot` never match a card row and `mcc` never matches a bank row. The data has them on one kind only.
* Bad, because tightening the policy later can make a pattern #45 already saved fail at query time.
* Bad, because one condition per kind per rule means two texts need two rules or one regex.
* Neutral, because the object has no version field. #45 decides whether it needs one when it starts persisting.

This refines ADR-0003: `search` stays as it is, and `text` reuses its normalization. It edits no earlier record.

### Confirmation

`tests/storage/match.test.ts` runs every condition kind against a real SQLite store, proves the exclusions keep rows whose column is empty, checks parameter order with the category filter, and asserts for eight matches that the SQL filter and the JS combiner over `flagMatch` select the same rows. `tests/core/match-regex.test.ts` table-tests the policy. `tests/mcp/tools/match-refusals.test.ts` proves an invalid match is refused, with the condition's path, before any query. `tests/mcp/match.test.ts` drives the delivery match through the assembled server.

## Pros and Cons of the Options

### (a) Keys are conditions, all ANDed

* Good, because the common case reads as written: `{ "regex": "ifood", "paymentMethod": "PIX" }`.
* Good, because there is one form, so #45 has nothing to canonicalize.
* Bad, because a rule cannot hold two values of one kind.

### (b) `{ all: [...] }` plus a loose-condition shortcut

* Good, because it is more expressive: nested groups, repeated kinds.
* Bad, because two forms say the same thing, and #45 must canonicalize them before comparing or storing.

### (c) Only `{ all: [...] }`

* Good, because it is uniform.
* Bad, because every rule gets one more level of nesting, and the issue's examples would have to change.

### (d) SQL with a registered regex function

* Good, because filtering stays where paging and totals already are.
* Good, because `DatabaseSync.function` exists since Node 22.13, the package's floor, and needs nothing native.
* Bad, because a JS function is called once per candidate row. The account and date filters run first, inside the CTE, so it only sees rows that survived them.

### (e) Everything in JS over the range's rows

* Good, because there would be one evaluator and no equivalence test.
* Bad, because `listTransactions` would lose SQL `LIMIT` and the keyset cursor, and would read the whole range through the derived-category subqueries to return one page.

### (f) Length plus shape refusals, compile once

* Good, because it refuses the shapes that cause catastrophic backtracking in practice, before any query runs, with a message that names the condition.
* Bad, because it is a heuristic, with a known gap (overlapping alternation).

### (g) Length limit only

* Good, because it is trivial.
* Bad, because `(a+)+$` is seven characters.

### (h) V8's linear-time engine

* Good, because it would be a real guarantee.
* Bad, because it is experimental and needs a process flag that an `npx` install cannot set reliably.
