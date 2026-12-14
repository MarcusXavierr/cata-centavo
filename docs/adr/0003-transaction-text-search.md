---
status: accepted
date: 2026-12-13
decision-makers: Marcus Xavier
---

# Search transactions by normalized description or exact CPF/CNPJ in one `search` input

## Context and Problem Statement

`listTransactions` and `summarizeTransactions` could filter by date, category, amount and account, but not by who was paid. Finding "every iFood order" meant paging the whole range and scanning descriptions in the model, and the same merchant shows up as `IFOOD`, `iFood *Restaurante`, `ifood.com` and `PAG*IFOOD`. A PIX counterparty is better identified by its CPF/CNPJ than by a description, which is often a generic `PIX ENVIADO`.

The cache already stores `description_norm`, written by `normalizeDescription` (uppercase, accents stripped, acquirer prefixes such as `PAG*` removed, trailing sequences and legal suffixes such as `LTDA` and `SA` dropped). It also stores `document`, digits only and indexed, which is absent on card rows (ADR-0001 §12.2). ADR-0001 §12.5 already says matching is a case-insensitive substring against the normalized form. Issue #26 asks for one optional `search` that also joins the `listTransactions` cursor.

## Decision Drivers

* What a person sees in a description must be findable, however the bank decorated it.
* A search must never silently match every row. That would be a wrong total with no error.
* The totals of `summarizeTransactions` with a `search` must equal the sum of the matching `listTransactions` rows.
* No cache migration and no new column for V1.
* One input, as the issue specifies.

## Considered Options

* Normalization: `normalizeDescription(term)`, then `instr(description_norm, term) > 0`, rejecting a term that normalizes to nothing
* Normalization: a light fold (accents, case, whitespace only), then `instr`
* Normalization: `normalizeDescription(term)` without handling the empty result
* Fields: `description_norm` only, plus `document` when the term is a CPF/CNPJ
* Fields: `description_norm` or `counterparty_name`
* Document detection: overload `search`; digits-only 11 or 14 after stripping `.`, `-`, `/` and spaces matches `document` exactly and skips the description
* Document detection: overload `search` with `document = ? OR instr(description_norm, ?)`
* Document detection: a separate `document` input

## Decision Outcome

Chosen options: the term goes through `normalizeDescription`, the same function that wrote `description_norm`, and matches with `instr(t.description_norm, ?) > 0`. A term that normalizes to an empty string (`"LTDA"`, `"SA"`, blanks) is refused at the zod boundary with an error naming `search`. When the term, stripped of `.`, `-`, `/` and spaces, is 11 or 14 digits (`isDocument`), it matches `t.document = ?` exactly and does not look at the description. `counterparty_name` is not searched.

The parsing lives in one pure function, `parseSearch` in `src/core/transaction-search.ts`. It returns `{kind: "text", term} | {kind: "document", document} | null`. Validation, `TransactionFilter.search`, the cursor fingerprint and the SQL all consume that one parsed value, so `"ifood"` and `"IFOOD"` share a cursor while a different term, or text versus document, is refused.

Running both sides through the same normalizer guarantees that a fragment of what someone sees in a description is found, and `PAG*IFOOD` matches `IFOOD`. The empty case demonstrably happens (`normalizeDescription("LTDA") === ""`), and an empty `instr` term would match every row, so the guard meets the project's "can it happen?" bar. An exact document match is what the issue specifies, and it keeps a CNPJ total free of accidental text hits.

### Consequences

* Good, because every iFood spelling the bank produces is found by `search: "ifood"`, with no `LIKE` wildcards to escape.
* Good, because `"12.345.678/0001-90"` and `"12345678000190"` return the same rows and use the existing `document` index.
* Good, because no migration is needed: the search runs inside the existing CTE, before the derived columns are computed.
* Good, because `search` is declared once, in the shared filter schema both tools use, so neither tool can forget it.
* Bad, because the term is normalized more aggressively than typed: `"loja 12345"` becomes `LOJA` and matches more than asked, and `"LTDA"` alone is refused instead of matching anything.
* Bad, because a PIX whose description is generic and whose name lives only in `counterparty_name` cannot be found by name, only by document.
* Bad, because a description that really contains 11 or 14 digits cannot be found by typing those digits: the input is read as a document.
* Bad, because card rows carry no document, so a CNPJ search never finds a card purchase from the same company.
* Neutral, because `instr` over `description_norm` is a full scan. No index helps a substring, and a few thousand rows per wallet make that irrelevant today.

### Confirmation

`tests/core/transaction-search.test.ts` tables the parsing. `tests/storage/transactions.test.ts` checks the SQL against an in-memory SQLite, including that a document search ignores a description with the same digits. `tests/mcp/tools/transactions.test.ts` (AT2) checks that both tools refuse an empty term and that a cursor is bound to its search. `tests/mcp/server.test.ts` (AT1) runs the assembled server over the MCP protocol against the real query.

## Pros and Cons of the Options

### `normalizeDescription` + `instr`, rejecting an empty term

* Good, because it follows ADR-0001 §12.5, and both sides pass through one function, so `PAG*IFOOD` matches `IFOOD`.
* Bad, because it needs a new validation error, and it widens some terms.

### Light fold, then `instr`

* Good, because it searches exactly what the user typed, with no surprise from suffix stripping.
* Bad, because `PAG*IFOOD` finds nothing (the prefix was stripped from the stored form), and the project would carry two normalizations.

### `normalizeDescription` without handling the empty result

* Good, because it is the simplest code.
* Bad, because `search: "SA"` becomes `""` and matches every row, giving a silently wrong total.

### `description_norm` only (+ `document`)

* Good, because it is literally what the issue's "What needs to happen" asks for, it reads one normalized column, and the SQL is trivial.
* Bad, because PIX rows named only in `counterparty_name` are not found by name.

### `description_norm` or `counterparty_name`

* Good, because it finds a PIX by the person's or company's name.
* Bad, because SQLite's `UPPER` is ASCII-only and does not strip accents, so it needs a new normalized column with a cache migration, or a registered JS function. Nobody has measured how many PIX rows need it.

### Exact `document` match only when the term is a CPF/CNPJ

* Good, because it is what the issue specifies (one input, exact match when it looks like a document), it reuses `isDocument`, and it uses the `transactions_by_document` index.
* Bad, because the behaviour depends on the input's shape, and an 11- or 14-digit run inside a description is unreachable by text.

### `document = ? OR instr(description_norm, ?)`

* Good, because it never misses a text match.
* Bad, because "every row carrying that document" gets polluted by text hits, and the totals mix two criteria.

### A separate `document` input

* Good, because it is explicit, with no guessing from the format.
* Bad, because it contradicts the issue's single input and adds another parameter to two tools, the cursor and the tests.

## More Information

Issue #26. Implementation plan: `docs/plans/2026-12-13-search-and-grouping-plan.md`. Grouping is recorded separately in ADR-0002. A follow-up for `counterparty_name` search should be opened only with real data showing how many PIX descriptions are generic.
