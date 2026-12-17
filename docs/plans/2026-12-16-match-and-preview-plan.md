# Structured `match` filter for the transaction tools, and `previewSpendingGroup`. Implementation plan (#48)

**Goal:** one JSON `match` object (`any` = OR of rules, each rule an object whose keys are conditions ANDed, optional `exclude` = rules that remove) accepted by `listTransactions`, `summarizeTransactions` and `compareSpending`, ANDed with their existing filters, compiled to SQL before `ORDER BY`/`LIMIT`, with regex through a JS function registered on the `node:sqlite` connection. A new `previewSpendingGroup` tool takes a `match` and reports seven months of totals that equal `summarizeTransactions` month by month (same read path, same formatter), which rule caught what, the top counterparties, and near misses (`excluded` and `partial`). The `match` type is exported from `src/core/` because #45 persists exactly this object.

**Inputs:** issue #48 (= `docs/backlog/14-transaction-match-and-preview.md`), #45's backlog (`docs/backlog/13-spending-groups.md`), the intake brief, Marcus's final decisions 48-Q0…Q5 (table below). Branch `feat/48-match-and-preview`, base `origin/main` (`a6b499a` at planning time, docs-only on top of `b9fc53d`; CI green, 1572 tests).

**Runtime:** Node 26 (`node --version` → `v26.x`). A test run that prints `tests 0` executed nothing and is a failure. No live Pluggy call is needed; every test uses synthetic rows. An optional anonymised sanity check (Step 0.3) may print counts only.

**Naming:** the totals tool is `summarizeTransactions` (renamed in 0.4.0). The old name (`get` + `Transactions` as one word, as a tool) must not appear anywhere this branch touches: code, descriptions, docs, tests, ADRs, commit messages, PR body. The `Bank.getTransactions` interface method is unrelated and stays.


---

## Decisions in force (Marcus, final)

| # | Decision |
|---|---|
| 48-Q0 | **One PR, four commits**, each green on the full CI sequence on its own: (1) types + validation; (2) SQL + regex function + the three tools; (3) the preview tool; (4) ADR + README. |
| 48-Q1 = A | A rule inside `any`/`exclude` is an object whose keys are conditions, **all ANDed** (`{ "regex": "ifood", "paymentMethod": "PIX" }`). No `{ all: [...] }` form. One condition per kind per rule. |
| 48-Q2 = A | Conditions compile to SQL **outside the CTE, next to `categoryCondition`, before `ORDER BY`/`LIMIT`**. Regex runs through a function registered with `DatabaseSync.function` (exists since Node 22.13.0; must return `1`/`0`, a boolean throws). The preview asks SQL for **one flag per condition** and only combines booleans in JS. An equivalence test proves the SQL combiner and the JS combiner select the same rows. |
| 48-Q3 = A | Regex: at most 200 characters; refuse backreferences, lookarounds and nested quantifiers; compile each pattern once; the refusal names the offending condition; validation happens before any query runs. |
| 48-Q4 = A | Preview window: the **6 full previous months plus the current month marked `partial`**. Accepts `cardsBy`, **default `"date"`** (what #45 groups count by); the description says this default differs from `summarizeTransactions`. Monthly totals **equal** `summarizeTransactions` for the same month and `cardsBy`, because they are read through the same period path (`readSpendingPeriod`) and formatted by the same group formatter; the preview never calls `classify` itself, so #50's `saved` carries over. |
| 48-Q5 = A | Near misses in two blocks: `excluded` (caught by a rule, then removed by an `exclude`, with the exclude index) and `partial` (rows satisfying some but not all conditions of a rule with 2+ conditions). Each block: `count`, `spent`, and up to 20 rows, largest first. |
| Data facts | CNPJ/CPF and `paymentMethod` exist only on bank rows; MCC only on card rows, stored without leading zeros (`"742"`), so input is normalized the same way. Regex and text run over `description_norm` (uppercase, no accents, acquirer prefixes / instalment markers / legal suffixes stripped). `src/storage/transactions.ts` is near the line limit: the compiler lives in a new `src/storage/match-sql.ts`. |
| Migrations | **None.** No CACHE bump (no column changes meaning, no seeded table; the regex function is registered at runtime on the connection). No DATA migration (nothing is persisted; the groups table is #45's). |
| ADR | Pre-assigned **0015**; **0016** for the second record (see Own calls). 0013/0014 belong to #50. Never another number. |
| Merge order | #39 any time; **#50 before #48**. Step 0 and "Rebase notes" say exactly what changes. |

## Own calls (planner's, not covered by Marcus's decisions)

1. **Condition names and values:** `category`, `document`, `cnpjRoot`, `text`, `regex`, `accountId`, `accountType`, `paymentMethod`, `mcc`, `amount: { minAmountCents?, maxAmountCents? }` (the top-level names, signed). One value per condition; OR across values = more rules.
2. **Strict rules:** unknown keys and empty rules are refused (ignoring a typo would widen the match). Limits: 1–20 `any` rules, 0–20 `exclude` rules.
3. **NULL-safe fragments** (`COALESCE((…), 0)`), verified on Node 26 that the naive `NOT` drops card rows.
4. **Nested-quantifier definition** (inner quantifier of any kind inside a group repeated by `*`, `+`, `{n,}`, `{n,m}` m>1, `{n}` n>1); overlapping alternation is a documented gap. Regex memo capped at 256 patterns; the SQL function re-checks the policy (defense in depth for #45's stored patterns).
5. **Unknown `accountId`** is refused after `load`, before any query, with the condition's path.
6. **SQL function name** `match_regexp` (not SQLite's `regexp`, to avoid implying `REGEXP` operator semantics).
7. **Extract `src/storage/transaction-filters.ts`** (the five CTE filter builders) so `transactions.ts` shrinks instead of growing; the builders are not what #50 edits.
8. **New store/reader method `flagMatch`** for the per-condition flags, rather than overloading `query`.
9. **Preview reads each month separately** through `readSpendingPeriod` (7 reads) so every month is, by construction, the summary's read for that month.
10. **Preview diagnostics** (rule hits, excludes, near misses, top counterparties) are by purchase date over the whole window whatever `cardsBy` says; with the default they coincide with the months.
11. **`partial` requires that no rule caught the row**; rule hits count rows that survived the excludes (a row can count under several rules); top counterparties = document when present, else normalized description, top 10, via `groupRows`'s `counterparty`/`merchant` axes.
12. **Preview input** is only `match` + `cardsBy` (what #45 stores).
13. **Second ADR (0016)** for the preview contract: it has its own rejected options and refines different records (0006/0010) than the match language (0003).
14. **Plan copy committed** to `docs/plans/` (repo convention, as #44 did).
15. **No `version` field**, no `accountSubtype` condition.

## What exploration established (grounding)

- **Shared filter input.** `transactionFilterFields` (`src/mcp/tools/transaction-input.ts:16`) is extended by `listTransactionsInput`, by `summarizeTransactionsInput` (`src/mcp/tools/transactions.ts:30`) and, via `.omit({ startDate, endDate })`, by `compareSpendingInput` (`src/mcp/tools/compare-spending.ts:22`). One new optional field there reaches all three. `toTransactionFilter` builds `TransactionFilter` (`src/core/contracts.ts:146`). `validationMessage` reports the first zod issue as `Invalid transaction filters: <path> <message>.`, so an issue raised at `match.any.1.regex` names the condition with no extra code.
- **SQL.** `buildQuery` (`src/storage/transactions.ts`, 281 lines, 236 code lines against the 250 `max-lines` warning) puts the cheap filters inside the `derived` CTE and `categoryCondition` (`src/storage/category-filter.ts`) **outside**, because it compares derived columns (`DERIVED_CATEGORY`, `DERIVED_LEAF` over `c_*`/`l_*`), then `ORDER BY local_date DESC, id DESC` and `LIMIT`. The CTE selects every `TRANSACTION_COLUMNS` entry, so `document`, `description_norm`, `payment_method`, `mcc`, `account_id`, `account_type`, `amount_cents` are readable unprefixed in the outer query. `categoryCondition([id])` already handles any tree id with descendants and `"none"`.
- **NULL trap (verified on Node 26).** `NOT (payment_method = 'PIX')` is `NULL` for a card row, so `exclude: [{ paymentMethod: "PIX" }]` written naively drops every card row. `NOT COALESCE((payment_method = ?), 0)` keeps it. Every condition fragment must be NULL-safe.
- **Regex function (verified on Node 26, and by the intake on 22.13.0).** `db.function("match_regexp", { deterministic: true }, fn)` works; returning `1`/`0` works; an exception inside the function surfaces as the query's error (`Invalid regular expression: /(/iu: Unterminated group`). `@types/node` 24.13 types `DatabaseSync.function`. Every store is built by `createTransactionStore(db, …)` (`src/bin/main.ts:249`, `tests/fakes/fake-source.ts:96`, the storage tests), so registering there reaches production and tests alike.
- **Search.** `parseSearch` (`src/core/transaction-search.ts`) and `normalizeDescription` (`src/core/description.ts`) are the text path; `addSearchFilter` uses `instr(description_norm, ?) > 0` (ADR-0003, literal, no `LIKE`). `isDocument`/`isCnpj` live in `src/core/counterparty.ts`. `isCategoryFilterValue` lives in `src/core/taxonomy.ts`.
- **Totals path.** `readSpendingPeriod` (`src/mcp/tools/spending-period.ts:89`) is the single reader behind `summarizeTransactions` and `compareSpending` (ADR-0006/0010): `toTransactionFilter` → `reader.query` (date mode) or `attributeToBills` (bill mode, card rows read undated). `loadCycles` fetches bills once for several ranges. `aggregate`/`groupRows` (`src/core/aggregate.ts`) call the private `classify`, the only place that decides spent/received/excluded. `formatGroup` (`src/mcp/tools/transactions-format.ts:95`, private) shapes each group: key field, `label`, `spent`, `received`, `total`, `count`, `sampleIds`. #50 adds `saved` there and to `GroupState`.
- **Cursor.** `fingerprint` (`src/mcp/cursor.ts:54`) canonicalizes every filter key recursively, so a `match` inside `TransactionFilter` binds the cursor with no new code.
- **Subcategory gaps** re-query with `{ ...filter, categories: groups }` (`src/mcp/tools/subcategory-gaps.ts`); the `match` rides along (AND), which is correct.
- **Fakes that implement the store/reader by hand:** `tests/mcp/tools/transactions.test.ts:40,109`, `compare-spending.test.ts:38`, `transaction-details.test.ts:14`. A new required method needs a stub in each. `tests/fakes/card-spending.ts` (`cardSpendingDeps(rows, today)`, bills on `card-1`/`card-2`) is the bill-mode harness to reuse. `createServer` builds its own system clock (`src/mcp/server.ts:66`), so an e2e preview call needs fixture dates relative to the real today.
- **Registration.** `REGISTRARS` (`src/mcp/server.ts:42`); `tests/mcp/server.test.ts:45` pins the ordered tool list.

---

## Design

### Wire shape of `match` (the contract #45 persists)

```json
{
  "any": [
    { "category": "11020000" },
    { "regex": "ifood|rappi" },
    { "regex": "ifood", "paymentMethod": "PIX" }
  ],
  "exclude": [{ "text": "ifood mercado" }]
}
```

Conditions (one per kind per rule, each a single value; OR across values = more rules):

| key | value | normalized to | SQL (outer query, each wrapped `COALESCE((…), 0)`) |
|---|---|---|---|
| `category` | any tree id or `"none"` (`isCategoryFilterValue`) | as given | `categoryCondition([value])` (descendants included) |
| `document` | CPF (11) or CNPJ (14), punctuation allowed | digits | `document = ?` |
| `cnpjRoot` | 8 digits, punctuation allowed (`12.345.678`) | digits | `length(document) = 14 AND substr(document, 1, 8) = ?` |
| `text` | non-empty after `normalizeDescription` (same rule as `search`), never read as a document | `normalizeDescription(value)` | `instr(description_norm, ?) > 0` |
| `regex` | ≤ 200 chars, compiles with `iu`, passes the safety check | as given (accents stripped only when compiling) | `match_regexp(?, description_norm) = 1` |
| `accountId` | non-empty string; must be a loaded account (checked after load, before any query) | as given | `account_id = ?` |
| `accountType` | `BANK` / `CREDIT` / `INVESTMENT` / `LOAN` | as given | `account_type = ?` |
| `paymentMethod` | 1–20 chars `[A-Za-z_]` | uppercase | `payment_method = ?` |
| `mcc` | string of 1–4 digits | leading zeros stripped (`"0742"` → `"742"`, `"0000"` → `"0"`) | `mcc = ?` |
| `amount` | `{ minAmountCents?, maxAmountCents? }`, integers, at least one, min ≤ max, signed like the top-level filters (negative = money out) | as given | `amount_cents >= ? AND amount_cents <= ?` (only the given bounds) |

Structure: `any` required, 1–20 rules; `exclude` optional, 0–20 rules; every rule a **strict** object with ≥ 1 known key (an unknown key such as `regexp` or an empty rule `{}` is refused: silently ignoring it would widen the match). No version field (#45 decides when it persists).

### Commit 1: the match type, its normalization, the regex policy, the JS combiner, the input schema

- **`src/core/transaction-match.ts`** (pure, no zod; dependency-cruiser `core-imports-no-packages`):
  - Types `TransactionMatch = { readonly any: readonly MatchRule[]; readonly exclude?: readonly MatchRule[] }`, `MatchRule = Partial<Readonly<{ category: CategoryFilterValue; document: string; cnpjRoot: string; text: string; regex: string; accountId: string; accountType: Account["type"]; paymentMethod: string; mcc: string; amount: AmountRange }>>`, exported for #45.
  - `CONDITION_KINDS` (readonly tuple, the canonical order) and limits `MAX_RULES = 20`, `MAX_EXCLUDES = 20`.
  - `normalizeMatch(raw): TransactionMatch` (digits only for documents, uppercase payment method, MCC without leading zeros, normalized text). Run by `toTransactionFilter`, so SQL, the cursor fingerprint and #45 see one canonical form.
  - Per-condition validators used by the zod layer, each returning `string | null` (the problem): `documentProblem`, `cnpjRootProblem`, `textProblem`, `mccProblem`, `paymentMethodProblem`, `amountProblem`.
  - `conditionLayout(match): readonly ConditionSlot[]` where `ConditionSlot = { part: "any" | "exclude"; rule: number; kind: ConditionKind }`, `any` rules first, then `exclude`, kinds in `CONDITION_KINDS` order. The **one** ordering both the SQL flag columns and the JS combiner use.
  - `evaluateFlags(layout, flags): MatchVerdict` → `{ matched, caughtBy: number[] (rules fully satisfied), excludedBy: number[] (exclude rules fully satisfied), partialOf: { rule, missing: ConditionKind[] }[] (rules with ≥ 2 conditions, ≥ 1 true, not all) }`. `matched = caughtBy.length > 0 && excludedBy.length === 0`. Lookups by kind through a `Map`, never a plain object indexed by a wire string.
- **`src/core/match-regex.ts`** (pure):
  - `regexProblem(pattern): string | null`, in this order: longer than 200 → `"is longer than 200 characters"`; does not compile with `iu` → `"does not compile: <engine message>"`; contains a backreference (`\1`–`\9`, `\k<`) → `"uses a backreference, which is refused because it can make a search hang"`; a lookaround (`(?=`, `(?!`, `(?<=`, `(?<!`) → same style; a nested quantifier → same style.
  - Nested-quantifier rule, implemented as a single left-to-right scan that skips escapes (`\x`) and character classes (`[...]`, with escapes inside) and keeps a stack of open groups, each with "contains a quantifier": on `)` read the next token; if it is a **repeating** quantifier (`*`, `+`, `{n,}`, `{n,m}` with m > 1, `{n}` with n > 1, lazy `?` suffix ignored) and the group contains any quantifier (`*`, `+`, `?`, `{…}`), refuse. A closed group propagates "contains a quantifier" to its parent. `(a+)?`, `(ab)+`, `a+b+`, `[a+]+` are accepted; `(a+)+$`, `(a*)*`, `(?:a|b+)*`, `((ab)+)+`, `(a{2,})+`, `(\d+){3}` are refused. Overlapping alternation (`(a|a)*`) is **not** caught; ADR-0015 says so.
  - `compileMatchRegex(pattern): RegExp`: throws when `regexProblem` is non-null (defense in depth for #45's persisted patterns), strips accents from the pattern (`NFD` + `/[\u0300-\u036f]/gu`), compiles with `iu`. Memoized in a module `Map<string, RegExp>` capped at 256 entries (cleared when full), so each pattern compiles once per process.
- **`src/mcp/tools/match-input.ts`**: `matchInput` zod schema: `z.strictObject` per rule, each condition `z.string().superRefine(...)` calling the core validator and adding the issue with the core's message, `category` via `isCategoryFilterValue`, `accountType` `z.enum`, `amount` `z.strictObject` + refine. `any: z.array(rule).min(1).max(20)`, `exclude: z.array(rule).max(20).optional()`, plus a refine that a rule has ≥ 1 key (`"must have at least one condition"`). **Not wired into `transactionFilterFields` yet**: commit 1 must not accept a `match` that nothing applies.
- **Tests (commit 1):** `tests/core/transaction-match.test.ts` (normalization table; `conditionLayout` order; `evaluateFlags` table: single rule, AND rule, exclude, two excludes, a row caught by two rules, partial on a 2-condition rule, no partial on a 1-condition rule; `partialOf` is reported whatever `caughtBy` says, and `match-preview.ts` is what keeps a caught row out of the `partial` block); `tests/core/match-regex.test.ts` (accept/refuse table above, 200 vs 201 chars, accent-insensitive compile: `"açaí"` matches `"ACAI"`, memo returns the same instance); `tests/mcp/tools/match-input.test.ts` (`matchInput.safeParse` issues carry the condition path and message: `any.1.regex`, `exclude.0.document`, unknown key, empty rule, 21 rules).
- Also in commit 1: `docs/plans/2026-12-16-match-and-preview-plan.md` (sanitized copy).

### Commit 2: SQL, the regex function, the three tools

- **Extract Module first, behavior-preserving:** move `accountAndDateConditions`, `addAmountFilters`, `addAccountFilters`, `addKeysetFilter`, `addSearchFilter` and `placeholders` from `src/storage/transactions.ts` to a new **`src/storage/transaction-filters.ts`** exporting `rowConditions(filter): { conditions: string[]; parameters: Array<string | number> }` (the five calls in today's order). Stryker comments move verbatim. Run the full suite green before touching anything else. These functions are not what #50 edits (#50 touches `TRANSACTION_COLUMNS` and the insert), so the move does not collide with it.
- **`src/storage/match-sql.ts`:**
  - `CONDITION_SQL: ReadonlyMap<ConditionKind, (value) => SqlFragment>` (the table above), each fragment wrapped as `COALESCE((…), 0)`.
  - `conditionFragments(match): readonly SqlFragment[]` in `conditionLayout` order.
  - `matchCondition(match): SqlFragment` = `((r0) OR (r1) …) AND NOT ((e0) OR …)` where a rule is its fragments ANDed; the `NOT` clause only when `exclude` is non-empty.
  - `matchFlagColumns(match)`: `{ select: ", (f0sql) AS match_flag_0, …", any: "(match_flag_0 OR … )", parameters }` for commit 3 (written here only if commit 3's equivalence test needs it sooner; otherwise in commit 3).
- **`src/storage/regexp-function.ts`:** `registerMatchFunctions(db)`: `db.function("match_regexp", { deterministic: true }, (pattern, text) => …)` returning `1`/`0`, `0` for a NULL or non-string text, via `compileMatchRegex` (so a refused pattern that somehow reaches SQL fails the query loudly instead of running). Called once at the top of `createTransactionStore`. Re-registering on the same connection (two stores over one `db`, as `categories.test.ts:110` does) must be harmless; the implementer confirms with a test.
- **`src/storage/transactions.ts`:** `buildQuery` collects the outer clauses (`categoryCondition` when `categories` is set, `matchCondition` when `match` is set) and joins them with `AND` after `SELECT * FROM derived`; nothing else changes. Net line count goes **down** (≈ −60 from the extraction, +6 here).
- **`src/core/contracts.ts`:** `TransactionFilter` gains `readonly match?: TransactionMatch` with a docblock ("ANDed with every other field; normalized by `normalizeMatch`").
- **`src/mcp/tools/transaction-input.ts`:** `transactionFilterFields` gains `match: matchInput.optional()`; `toTransactionFilter` adds `match: normalizeMatch(input.match)` when present (one more `with…` helper to stay under the complexity ceiling). `compareSpending`'s `.omit` keeps it; `readPeriods` already spreads the filters into each period.
- **Unknown `accountId`:** `matchAccountRefusal(match, accounts): string | null` in `src/mcp/tools/transaction-guards.ts`, returning `Invalid transaction filters: match.any.0.accountId is not one of the connected accounts.` (path of the first offending condition). Called right after `reader.load` in `listTransactions`, `summarizeTransactions`, `compareSpending` (and the preview in commit 3), before any query.
- **Descriptions (append-only, one sentence or bullet each, so #50's edits rebase cleanly; humanize):**
  - `summarizeTransactions`, `compareSpending`: a "Use this tool when" bullet: "You need a total that one filter cannot express (delivery is a subcategory plus iFood paid by PIX minus iFood Mercado), by passing `match`." and, at the end of `Returns:`, one paragraph describing `match`: `any` rules OR-ed, the keys of one rule AND-ed, `exclude` rules removed, the condition list, that it is ANDed with the other filters, that `paymentMethod`, `document` and `cnpjRoot` only exist on bank rows and `mcc` only on card rows, that `text`/`regex` read the normalized description (uppercase, no accents, no `PAG*`-style prefixes, `LTDA`-style suffixes or `03/12` markers), and that regex refuses backreferences, lookarounds and nested quantifiers. Kept in one exported constant `MATCH_DESCRIPTION` in `match-input.ts` and interpolated, so the four tools cannot drift.
  - `listTransactions`: the same constant, plus "The cursor belongs to the exact filters used for the request, `search` and `match` included."
- **Fakes:** none change in commit 2 (no new store method yet).

### Commit 3: the preview

- **Store/reader method `flagMatch(filter, match): readonly FlaggedTransaction[]`** (`FlaggedTransaction = { readonly row: DerivedTransaction; readonly flags: readonly boolean[] }`, flags in `conditionLayout(match)` order). Added to `TransactionStore` and `TransactionReader` (`src/core/contracts.ts`, `src/core/transactions.ts` pass-through). In `src/storage/transactions.ts`: the same CTE built from `rowConditions(filter)` (the filter's own `match`, if any, is ignored), then `SELECT *, <flag columns> FROM derived WHERE <any flag>` ordered like `query`; rows mapped with `rowToDerived`, flags read as `=== 1`. The SQL is assembled in `match-sql.ts`; `transactions.ts` only gets the ~12-line method and its store entry. Stubs `flagMatch: () => []` in the four hand-built fakes listed above.
- **Window:** `previewMonths(today): readonly { month; startDate; endDate; partial }[]` in `src/core/calendar.ts` (pure; `addMonths`, `dayInMonth`, `daysInMonth` exist): the 6 months before `today`'s month, then `today`'s month with `partial: true`; each range is the whole calendar month (`YYYY-MM-01` to the last day), the current one included, exactly as `summarizeTransactions` wants whole months for bill mode.
- **`src/core/match-preview.ts`** (pure; imports `groupRows`, `groupName`, `GROUP_BY` from `aggregate.ts`; **never** `classify`/`isSelfTransfer`):
  - `previewDiagnostics({ flagged, layout, today }): MatchDiagnostics`:
    - `rules[i] = { rule: i, count, spentCents }` over the rows the rule caught **that survived the excludes** (a row caught by two rules counts in both; the description says so). `spentCents` = `groupRows(rows, today).spentCents`.
    - `excludes[j] = { exclude: j, removed, spentCents }` over rows caught by ≥ 1 rule and removed by exclude `j`.
    - `nearMisses.excluded`: rows caught by ≥ 1 rule and removed by ≥ 1 exclude; `count`, `spentCents`, up to 20 rows sorted by `|amountCents|` desc then id, each with `excludedBy`.
    - `nearMisses.partial`: rows with **no rule fully satisfied** that satisfy ≥ 1 but not all conditions of some rule with ≥ 2 conditions; same totals and sample, each row with `partialOf: [{ rule, missing: [kinds] }]`.
    - `topCounterparties`: over matched rows; rows with a `document` grouped by `groupRows(…, "counterparty")` (name from `groupName`), rows without one by `groupRows(…, "merchant")` (key `descriptionNorm`, since card rows never carry a document); merged, sorted by `spentCents` desc then key, top 10, each `{ key, kind: "document" | "description", name, count, spentCents }`.
  - Counting rules come from `groupRows`, so a future `saved` (#50) or a new exclusion (#43) changes these figures the same way it changes the totals.
- **`src/mcp/tools/preview-spending-group.ts`** (`registerPreviewSpendingGroup`, `handlePreviewSpendingGroup`, shaped like `compare-spending.ts`'s `prepare`/`execute`):
  - Input `z.object({ match: matchInput, cardsBy: cardsByInput })`. No dates, no other filters: #45 stores only the `match`.
  - After `reader.load`: `unavailableRefusal`, `oneCurrency`, `matchAccountRefusal`.
  - Monthly totals: `cycles = loadCycles({ cardsBy: input.cardsBy ?? "date", ranges: months, input: {}, accounts, bank, closingDays })`, then for **each month** `readSpendingPeriod({ reader, input: { startDate, endDate, match }, accounts, cycles, today })` and `aggregate(period.rows, today, GROUP_BY.month)`. One read per month (7 cheap queries) rather than one wide range, so each month is by construction the read `summarizeTransactions` does for that month.
  - Diagnostics: `reader.flagMatch(toTransactionFilter({ startDate: first month start, endDate: current month end }, accounts), match)` → `previewDiagnostics`. **Always by purchase date over the whole window**, whatever `cardsBy` says (bill attribution of near-miss rows would need a second attribution path); with the default `"date"` it is the same row set as the monthly totals. The description says so.
- **`src/mcp/tools/preview-spending-group-format.ts`:** payload `{ window: { from, to }, cardsBy, currency, months: [...], rules, excludes, topCounterparties, nearMisses: { excluded: { count, spent, rows }, partial: { count, spent, rows } }, accountsCovered, dataThrough }`. Each month is **`formatGroup(group, "month", accounts)`** from `transactions-format.ts` (the only edit there: `export`), plus `partial: true` on the current month. A month with no rows uses an all-zero `TransactionGroup` built by one small helper typed against `KeyedGroup`, so when #50 adds a money field the compiler forces the helper to carry it. Near-miss rows: `{ id, date, description, amount, accountId, excludedBy | partialOf }` (signed decimal amount via `toDecimal`). Money as `toDecimal`, absent keys pruned.
- **Description** (`PREVIEW_SPENDING_GROUP_DESCRIPTION`, three parts like the others): Use this tool when you are about to answer a question with a `match` you built (delivery, the car, Uber and 99), or before saving one, to see whether it catches what it should and what it leaves out. Returns: the 6 full previous months plus the current one (marked `partial`), each with the same fields `summarizeTransactions` returns for that month; **card purchases count by purchase date by default (`cardsBy: "date"`), unlike `summarizeTransactions`, which counts by bill**; pass `cardsBy: "bill"` to match a default summary. Then which rule caught how many rows (a row can count under several rules), what each `exclude` removed, the top 10 counterparties, and near misses: `excluded` rows (caught, then removed by the listed exclude) and `partial` rows (part of a multi-condition rule matched, with the missing conditions), each with a count, a total and up to 20 rows, largest first. Rule counts, counterparties and near misses are by purchase date over the whole window. Never add months up yourself. Plus the `MATCH_DESCRIPTION` paragraph.
- **`src/mcp/server.ts`:** `registerPreviewSpendingGroup` **appended at the end of `REGISTRARS`** (after `registerListSources`), the append-only rule for hotspots. `tests/mcp/server.test.ts` gets `"previewSpendingGroup"` at the end of the pinned list.

### Commit 4: ADRs, index, README

- **`docs/adr/0015-structured-match-filter-evaluated-in-sql.md`** (MADR default template, `status: accepted`, `date: 2026-12-16`, `decision-makers: Marcus Xavier`). Title: "Select transactions with a structured `match` (OR of AND-rules, minus exclusions) compiled to SQL, with regex as a registered function under a safety policy (refines 0003)". Context: the issue, flat AND filters plus one `search` cannot express delivery or the car, #45 persists the object. Drivers: one object tested and saved; `listTransactions` paging and `summarize == Σ list` must hold by construction; no native dependency in an `npx` package; one hanging regex freezes every tool (the server is one event loop). Considered options with their strongest argument and their bad consequences: rule shape (a) keys-are-conditions AND (chosen), (b) `{ all: [...] }` plus a loose-condition shortcut (more expressive, but two forms for one thing and #45 must canonicalize), (c) only `{ all: [...] }` (uniform, but verbose and the AC changes); evaluation (d) SQL with a registered regex function (chosen), (e) everything in JS over the range's rows (one evaluator, but `listTransactions` loses SQL `LIMIT`/keyset and reads the whole range through the derived subqueries to page); regex safety (f) length + refuse backreferences, lookarounds and nested quantifiers + compile once (chosen), (g) length only (`(a+)+$` is 7 characters), (h) V8's linear engine (real guarantee, but experimental and needs a process flag an `npx` install cannot set reliably). Consequences: Good (OR and exclusions in every read tool; paging and totals agree by construction; each condition's meaning lives in one place, SQL). Bad (two combiners, SQL and JS, kept equal only by a test; overlapping alternation such as `(a|a)*` is not caught; some legitimate patterns are refused; regex only sees the normalized description, so `PAG*` prefixes, `LTDA` suffixes and `03/12` markers are invisible to it; `paymentMethod`/`document`/`cnpjRoot` never match a card row and `mcc` never matches a bank row; a policy tightened later can make a pattern #45 already saved fail at query time; one condition per kind per rule, so two texts need two rules or a regex). Neutral (no version field; #45 decides). It refines ADR-0003 (search stays as is, `text` reuses its normalization) and edits nothing.
- **`docs/adr/0016-preview-spending-group-mirrors-summarize.md`** (same front matter). Title: "Preview a `match` over six full months plus the current one, counted by purchase date by default, through the same read and formatter as `summarizeTransactions` (refines 0006 and 0010)". Drivers: the agent must test what #45 will count (purchase date); the preview's months must never drift from a summary. Options: window (a) 6 full + current partial (chosen), (b) 5 full + current (more literal, one month less history); card counting (c) default `"date"` (chosen), (d) default `"bill"` like the summary (consistent, but tests a number the saved group will never report); near misses (e) `excluded` + `partial` row samples (chosen), (f) grouped by merchant (compact, but the AC asks for the rows), (g) `excluded` only (misses "satisfies part of a rule"). Bad consequences: a default that differs from `summarizeTransactions`, so the agent must pass `cardsBy` to compare; diagnostics are by purchase date even in bill mode; seven reads per call; `partial` of a broad rule can hold hundreds of rows, only 20 reach the wire. Confirmation: the month-by-month equality test.
- **`docs/adr/README.md`:** append two rows at the end of the table (0013/0014 are #50's and may land before; append after whatever is there).
- **README.md:** under **Spending**, one bullet: "`summarizeTransactions`, `compareSpending` and `listTransactions` also take `match`: rules OR-ed together, the conditions inside a rule AND-ed (category, CPF/CNPJ, CNPJ root, text, regex, account, payment method, MCC, amount range), and rules that exclude." and one for `previewSpendingGroup`. Under **What it cannot see**, one bullet: payment method and CPF/CNPJ only exist on bank rows and MCC only on card purchases, so a `match` condition on them never catches the other kind; regex sees the cleaned-up description, not the raw one. Humanize.

### Design patterns

- **Specification (composite), compiled twice.** Conditions are leaf specifications, a rule is their AND, `any` the OR of rules, `exclude` the NOT of an OR. The tree is plain data (what #45 stores), interpreted once into SQL (`match-sql.ts`, for every read) and once as a boolean combiner over SQL-computed flags (`evaluateFlags`, for the preview). Each condition's meaning exists only in SQL; JS never re-implements a condition, which is what makes the equivalence test meaningful.
- **Strategy table:** `CONDITION_SQL` (`Map<kind, fragment builder>`), one entry per condition kind; adding a kind is one entry plus one validator, never a branch in the compiler.
- **Shared layout as the single source of ordering:** `conditionLayout` fixes flag positions for both SQL columns and the JS combiner, so they cannot disagree about which flag is which.
- **Facade reuse, no new totals path:** the preview reads through `readSpendingPeriod` and formats through `formatGroup`, exactly like `summarizeTransactions` (ADR-0006/0010), so the AC4 equality holds by construction and future changes to `classify` or the group money flow into the preview for free.
- **Extract Module:** `transaction-filters.ts` (size refactor, behavior-preserving first).

---

## Acceptance tests (write first, red → green)

Behavior-first against public surfaces: MCP tool calls and their JSON, the store's `query`/`flagMatch`, core exports. Real in-memory SQLite stores (`fakeSource`, `cardSpendingDeps`, `openDatabase` with `CACHE_MIGRATIONS`); fakes only at the Pluggy boundary and the clock. Absent keys asserted as absent, never `null`. Synthetic data only. New ATs live in **new files** to stay off #50's hotspots.

**AT1 (e2e, assembled server): "The delivery `match` lists delivery rows and iFood PIX payments but no iFood Mercado row, and `summarizeTransactions` and `compareSpending` total exactly the listed rows."** `tests/mcp/match.test.ts`, `createServer({ source: fakeSource(...) })` over `InMemoryTransport` (pattern: `tests/mcp/subcategories.test.ts`). Fixture (May 2026 and April 2026): card `ifood-1` (`11020000`, "IFOOD *RESTAURANTE X", −45.00), card `rappi` (`11020000`, "RAPPI", −30.00), card `delivery-other` (`11020000`, "ZE DELIVERY", −25.00), bank PIX `ifood-pix` (`05000000`, "Pix enviado IFOOD", CNPJ, `paymentMethod: "PIX"`, −60.00), card `mercado-1` and `mercado-2` ("IFOOD MERCADO …", `11010000`/`11020000`, −80.00 / −20.00), card `restaurant` (`11010000`, −50.00), bank card-bill payment (`05100000`, −500.00), and one April delivery row. `match = { any: [{ category: "11020000" }, { regex: "ifood|rappi" }], exclude: [{ text: "ifood mercado" }] }`.
- `listTransactions` (limit 100) ids = `{ifood-1, rappi, delivery-other, ifood-pix}`; no `mercado-*`.
- `listTransactions` with `limit: 2` walked by cursor returns the same 4 ids, no duplicates (paging stays in SQL); a cursor from one `match` is refused under another `match`.
- `summarizeTransactions` with the same `match`: `spent` = Σ of the listed rows' amounts (160.00) and Σ groups' `count` = 4.
- `compareSpending` April vs May with the `match`: `spentA`/`spentB` equal two `summarizeTransactions` calls.
- With `categories: ["11000000"]` added, `ifood-pix` drops out (AND with existing filters).
- A bad regex through the server (`{ regex: "(" }` in `any[1]`) returns `isError` with `match.any.1.regex` in the text.
- `listTools` lists `previewSpendingGroup`; one `previewSpendingGroup` call with fixture rows dated relative to the real today (the server uses the system clock) returns 7 months, the last `partial: true`, and its current-month `spent` equals `summarizeTransactions` for the current month with `cardsBy: "date"`. (The e2e wiring proof for the preview; the behavior lives in AT4.)

**AT2 (integration, real SQLite store): "Each condition kind selects the rows it names, `cnpjRoot` matches every branch of one company, exclusions keep rows whose column is empty, and the SQL and JS combiners agree."** `tests/storage/match.test.ts`, store from `openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" })` + `createTransactionStore`, rows inserted with `replaceAccount`.
- Table, one `it` per row: `cnpjRoot: "12.345.678"` → bank rows with CNPJ `12345678000190` **and** `12345678000271`, not `12345679000100`, not a CPF starting `12345678`; `document` exact; `text: "Açaí"` → `ACAI DO ZE`; `regex: "^uber|99 ?pop"` (case/accent-insensitive) over `description_norm`; `mcc: "0742"` and `"742"` → the card row stored `"742"`; `paymentMethod: "pix"` → bank PIX rows only; `accountType: "CREDIT"`; `accountId`; `amount: { minAmountCents: -5_000, maxAmountCents: -1_000 }`; `category: "11000000"` → its `11020000` rows (descendants); `category: "none"` → uncategorized rows.
- NULL-safety: `{ any: [{ regex: "ifood" }], exclude: [{ paymentMethod: "PIX" }] }` keeps the iFood **card** row (NULL payment method) and drops only the PIX one. Same for `exclude: [{ cnpjRoot }]` with card rows (NULL document) and `exclude: [{ mcc }]` with bank rows. **Red with a naive `NOT (…)`.**
- `match` combined with `categories`, `search`, `minAmountCents` and `limit`: AND semantics; `limit` applies after the match (the 2 newest *matching* rows).
- **Equivalence:** for each `match` in a table of ~8 (single rule; AND rule; three rules; exclude on a nullable column; two excludes; a rule that matches nothing; every kind at once; the delivery match), `ids(store.query({ ...WIDE, match }))` equals `ids(store.flagMatch(WIDE, match).filter(({ flags }) => evaluateFlags(conditionLayout(match), flags).matched))`, both non-trivially sized. Also every returned flag is a boolean and a row with all flags false never comes back from `flagMatch`.
- Regex runs once compiled: a pattern refused by the policy (`"(a+)+$"`) passed straight to `store.query` throws (storage defense in depth), never hangs.

**AT3 (tool integration): "An invalid `match` is refused before any query runs, and the message names the offending condition."** `tests/mcp/tools/match-refusals.test.ts`, handlers called directly with a recording reader (pattern: `recordingStore` in `tests/mcp/tools/transactions.test.ts`). Table over `handleSummarizeTransactions`, `handleListTransactions`, `handleCompareSpending` and `handlePreviewSpendingGroup`:
- `{ any: [{ category: "11020000" }, { regex: "(" }] }` → error text starts `Invalid transaction filters: match.any.1.regex does not compile`; the reader recorded **no** filter (refused before any query; the message is the validation one, not `Cannot read transactions:`).
- `"(a+)+$"`, `"(a)\\1"`, `"(?=x)"`, `"(?<!x)"`, a 201-character pattern → each refused at `match.any.0.regex` with its reason; a 200-character safe pattern is accepted.
- `category: "12345678"` → `match.any.0.category`; `document: "123"` → `match.exclude.0.document`; `cnpjRoot: "1234567"`; `mcc: "12345"`; `text: "LTDA"` (empty after normalizing); `amount: {}` and `{ minAmountCents: 10, maxAmountCents: 5 }`; `{}` as a rule; `{ regexp: "x" }` (unknown key); `any: []`; 21 rules.
- `accountId: "acc-unknown"` → `match.any.0.accountId is not one of the connected accounts`, after load, with no query recorded.

**AT4 (tool integration, the preview): "The preview of the delivery `match` lists the excluded iFood Mercado rows as near misses, and its monthly totals equal `summarizeTransactions` month by month, by purchase date by default and by bill when asked."** `tests/mcp/tools/preview-spending-group.test.ts`, `cardSpendingDeps(rows, "2026-12-20")` (real SQLite reader, bills on `card-1`/`card-2`, fixed clock).
- Fixture across 2026-06 … 2026-12: delivery card rows in several months, a card delivery purchase dated `2026-12-03` on November's bill (`billId: "nov"`), an iFood PIX bank row, three iFood Mercado card rows (two months), a refund (positive) inside the match, a card-bill payment, rows in 2026-05 (outside the window) and a future-dated instalment.
- `months` = `2026-06` … `2026-12` in order; only `2026-12` has `partial: true`. For every month, the month object without `partial` **deep-equals** `summarizeTransactions({ match, startDate, endDate, groupBy: "month", cardsBy: "date" })`'s single group (every key: `spent`, `received`, `total`, `count`, `sampleIds`, `label`, and whatever #50 adds), and an empty month has `spent: "0.00"` equal to that summary's top-level `spent`. The 2026-05 row is in no month.
- With `cardsBy: "bill"`: the same equality against `summarizeTransactions` with its default counting; the `2026-12-03` purchase moves from December (date) to November (bill).
- `nearMisses.excluded.rows` are exactly the three Mercado rows, largest first, each `excludedBy: [0]`; `count: 3`, `spent` their total; `excludes: [{ exclude: 0, removed: 3, spent }]`.
- With `any: [{ regex: "ifood", paymentMethod: "PIX" }]`: the iFood **card** rows appear in `nearMisses.partial.rows` with `partialOf: [{ rule: 0, missing: ["paymentMethod"] }]`, the PIX row is in the totals and not in `partial`; a 1-condition rule produces no partial rows.
- 21 partial rows → `count: 21`, 20 rows on the wire, largest first.
- `rules` gives each rule's `count`/`spent` (a row caught by two rules counted in both); `topCounterparties` lists the PIX row's CNPJ with `kind: "document"` and card merchants by description, top 10 by `spent`.
- No `null` anywhere in the payload (keys absent instead).

Supporting tests (required, not ATs): `tests/core/transaction-match.test.ts`, `tests/core/match-regex.test.ts`, `tests/mcp/tools/match-input.test.ts` (commit 1, listed above); `tests/core/calendar.test.ts` gains `previewMonths` cases (January rolls back into the previous year; the current month's end is its last day); `tests/core/match-preview.test.ts` (diagnostics over hand-built flagged rows: the partial-vs-caught rule, sorting ties by id, the 20 cap, top-10 merge of the two axes); `tests/mcp/cursor.test.ts` (two filters differing only in `match` rule order give different fingerprints, identical ones the same); `tests/mcp/server.test.ts` (tool list); description tests in the existing tool test files: each of the four descriptions contains `match` and `exclude`, the preview's says its default is by purchase date, and none contains the old tool name. Existing assertions are updated, never deleted.

---

## Implementation order (TDD)

**Step 0 (before any code):**
1. `git fetch origin && git log --oneline origin/main -15`. If #50 (`fix/50-money-set-aside`) has merged, `git rebase origin/main` (the branch is still empty) and apply "Rebase notes". Record the base you started from.
2. Baseline: `npm test` → 1572 passing (or the post-rebase baseline).
3. Optional, anonymised: with the real creds in env, count only how many cached bank rows have `payment_method` and how many card rows have `mcc` (percentages), to confirm the data facts. Never print descriptions, documents or amounts. Skip if creds are absent.

**Commit 1:**
1. Core tests red (`transaction-match`, `match-regex`), then `transaction-match.ts`, `match-regex.ts` → green.
2. `match-input.test.ts` red → `match-input.ts` (not wired) → green.
3. Plan copy (sanitized) to `docs/plans/2026-12-16-match-and-preview-plan.md`.
4. CI sequence → `feat: describe transaction matches as OR-ed rules of AND-ed conditions, with a safe regex policy`.

**Commit 2:**
1. Extract `transaction-filters.ts`; full suite green untouched.
2. AT2 (minus `flagMatch`/equivalence), AT1 (list/summarize/compare/cursor/bad-regex parts) and AT3 for the three tools → red.
3. `match-sql.ts`, `regexp-function.ts`, `buildQuery` wiring, `TransactionFilter.match`, `transactionFilterFields`/`toTransactionFilter`, `matchAccountRefusal` in the three handlers → green.
4. `MATCH_DESCRIPTION` and the three description edits; description tests.
5. CI sequence → `feat: filter listTransactions, summarizeTransactions and compareSpending by a structured match`.

**Commit 3:**
1. AT2 equivalence part, AT4, AT1's preview part, AT3's preview rows, `match-preview`/`calendar` core tests, server list → red.
2. `flagMatch` (contracts, reader, store, `match-sql.ts` flag columns, fake stubs) → AT2 equivalence green.
3. `previewMonths`, `match-preview.ts`, `export formatGroup`, the tool + formatter + description, `REGISTRARS` → green.
4. CI sequence → `feat: preview a match month by month with the rows it misses`.

**Commit 4:**
1. ADR-0015, ADR-0016, index rows, README; `humanizer` over every prose change (descriptions included).
2. Mutation, scoped (below). Kill survivors with an assertion or disable with a one-line reason (`// Stryker disable next-line <Mutator>: <why>`).
3. CI sequence → `docs: record the match filter and preview decisions`, body `Closes #48`.

Mutation scope (after commits 2 and 3; not a CI gate): `node tools/stryker-preflight.js && npx stryker run --force --mutate "src/core/transaction-match.ts,src/core/match-regex.ts,src/core/match-preview.ts,src/core/calendar.ts,src/storage/match-sql.ts,src/storage/regexp-function.ts,src/storage/transaction-filters.ts,src/storage/transactions.ts,src/mcp/tools/match-input.ts,src/mcp/tools/transaction-input.ts,src/mcp/tools/transaction-guards.ts,src/mcp/tools/preview-spending-group.ts,src/mcp/tools/preview-spending-group-format.ts" && npm run mutation:report`.

## Rebase notes (exact)

- **After #50 merges** (expected before this branch): `GroupState`/`GroupMoney` gain saved fields and `formatGroup` emits `saved`. Keep #50's `formatGroup` body and add only the `export`. The zero-month helper in `preview-spending-group-format.ts` must carry #50's new money fields (the compiler says which). AT4's deep-equal then covers `saved` with no change; confirm a month with a set-aside row shows the same `saved` as the summary (add one fixture row if #50's fixtures make it cheap). `TRANSACTION_COLUMNS` gains #50's operation-type column: untouched here (the extraction moves only the filter builders), and `flagMatch` maps rows with `rowToDerived`, so the new field arrives on its own. Description strings in `transactions.ts`/`compare-spending.ts`: keep #50's sentences and re-append the `match` bullet and the `MATCH_DESCRIPTION` interpolation. `docs/adr/README.md`: keep 0013/0014, then 0015/0016. `tests/mcp/tools/{transactions,compare-spending}.test.ts`: keep both sides' appended tests and add `flagMatch: () => []` to the hand-built fakes on #50's version. Re-run the full CI sequence after the rebase, before the Finish Line.
- **If #50 has not merged** when the Finish Line runs: open the PR anyway; the PR body says that #50 should merge first and that AT4 will then cover `saved`.
- **#39** touches `src/pluggy/*` only: no conflict. **#43** starts after #50 and never touches the match code; AT4's equality keeps the preview honest about its new exclusion.

## Risks (specific)

- **NULL semantics** (verified above): every fragment `COALESCE((…), 0)`; flags read as `=== 1`. AT2's nullable-exclude rows are the guard.
- **Regex cost.** `match_regexp` runs once per candidate row; the outer `WHERE` sees only rows that survived the CTE's account/date filters, and `description_norm` is short. Patterns are memoized. Catastrophic shapes are refused; overlapping alternation is the known gap (ADR-0015).
- **Parameter order.** Outer clauses append parameters after the CTE's; the category clause and the match clause must push in the order they appear in the SQL. AT2's combined-filter row catches a swap.
- **`flagMatch` size.** A broad rule (`category: "11000000"`) over 7 months returns every food row with its flags; fine for a personal cache (thousands of rows), and only 20 near-miss rows per block reach the wire.
- **Bill-mode diagnostics differ from bill-mode months** (diagnostics are by purchase date). Stated in the description and ADR-0016; AT4 asserts the months only.
- **Line budgets:** `storage/transactions.ts` goes down (~236 → ~190 code lines); `transaction-input.ts` 89 → ~100; `transaction-guards.ts` +15; `transactions-format.ts` +0 (one `export`); new files stay under 200. `list-transactions.ts` (150) gets one guard call and a description sentence.
- **Hotspots with #50:** `server.ts` and `server.test.ts` append one entry each; `transactions-format.ts` one keyword; descriptions append-only; `aggregate.ts` untouched (only imported).

## Not in scope

Persisting a `match` or a `group` filter (#45); server `instructions` (#45); a `version` field on `match`; `accountSubtype` as a condition; multiple values per condition; changing `search`; `withoutSubcategory` driven by categories inside a `match`; anything under `.github/workflows/`; `CHANGELOG.md` (written at release).

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket move. Run every step in order without asking.

Base branch: `origin/main` · Branch: `feat/48-match-and-preview` · Ticket: GitHub issue `#48` (MarcusXavierr/cata-centavo; no project-board step)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created or modified. Nothing else.

User rule: tests **and** linter before **every** commit (all four, and any fix commit), in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

### Basic Package
1. **Tests:** first the related files: `node --test tests/core/transaction-match.test.ts tests/core/match-regex.test.ts tests/core/match-preview.test.ts tests/core/calendar.test.ts tests/core/aggregate.test.ts tests/storage/match.test.ts tests/storage/transactions.test.ts tests/storage/categories.test.ts tests/mcp/cursor.test.ts tests/mcp/match.test.ts tests/mcp/server.test.ts tests/mcp/tools/match-input.test.ts tests/mcp/tools/match-refusals.test.ts tests/mcp/tools/preview-spending-group.test.ts tests/mcp/tools/transactions.test.ts tests/mcp/tools/compare-spending.test.ts tests/mcp/tools/transaction-details.test.ts`. Then the full suite as CI runs it: `set -o pipefail; out=$(mktemp); npm test 2>&1 | tee "$out" && grep -qE "^(#|ℹ) tests [1-9]" "$out" && grep -qE "^(#|ℹ) fail 0" "$out"`. All pass, count above the 1572 baseline (or above the post-rebase baseline).
2. **Lint / format:** `npm run lint` (CI's `eslint src tests`; the user rule wants the full CI step). While iterating: `npx eslint <changed .ts files> --format ./tools/eslint-formatter-agent.js`. Errors fail (`local/complexity-ceiling` included). Warnings in changed files are sensors: split any file near `max-lines` 250, keep functions under 50 lines / complexity 6, no ternaries. CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps` (no cycles; `src/core/` imports no package and nothing from storage/mcp/pluggy; no orphans). Fix every error in code, never with ignores or baselines.
   - Mutation (Implementation order, after commits 2 and 3), scoped to new/changed src files only. Not a CI gate.
   - N/A: `npm run build` and the `floor` job (build steps); `npm run coverage` (a report).

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm the problem is real, comes from this branch, and that the fix respects the project's rules (CLAUDE.md, ADR-0002, ADR-0003, ADR-0006, ADR-0010, ADR-0015/0016, the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread. Reject any finding that undoes a Marcus decision (48-Q0–Q5) and cite the decision.

Before staging any committed doc (`docs/plans/2026-12-16-match-and-preview-plan.md`, ADR-0015/0016, README): grep them for local machine paths and rewrite any hit generically; `git diff origin/main...HEAD | grep -n "get""Transactions\b"` must find only the `Bank` interface method, never the old tool name; no real descriptions, documents or amounts from the live cache anywhere (fixtures are synthetic). Added lines containing `***` (masked text) are a stop: `git diff --staged | grep -n '^+.*\*\*\*'` must be empty except intentional Markdown or regex literals the implementer can point to (e.g. a test pattern).

4. **Implementation review:** stage the changed files by name (never `git add -A` / `.`). Run `flagrare:implementation-review`. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit the feature:** four commits (Conventional Commits, as in `git log`), each preceded by a green Basic Package; if the work arrived in one pass, split it by staging files by name, and make sure each commit's tree passes the CI sequence on its own (`git stash -k` the rest and run it):
   - **Commit 1:** `feat: describe transaction matches as OR-ed rules of AND-ed conditions, with a safe regex policy`. Files: `src/core/transaction-match.ts` (new), `src/core/match-regex.ts` (new), `src/mcp/tools/match-input.ts` (new, not wired), `tests/core/transaction-match.test.ts`, `tests/core/match-regex.test.ts`, `tests/mcp/tools/match-input.test.ts`, `docs/plans/2026-12-16-match-and-preview-plan.md`.
   - **Commit 2:** `feat: filter listTransactions, summarizeTransactions and compareSpending by a structured match`. Files: `src/storage/transaction-filters.ts` (new), `src/storage/match-sql.ts` (new), `src/storage/regexp-function.ts` (new), `src/storage/transactions.ts`, `src/core/contracts.ts`, `src/mcp/tools/transaction-input.ts`, `src/mcp/tools/match-input.ts` (`MATCH_DESCRIPTION`), `src/mcp/tools/transaction-guards.ts`, `src/mcp/tools/list-transactions.ts`, `src/mcp/tools/transactions.ts`, `src/mcp/tools/compare-spending.ts`, `tests/storage/match.test.ts` (new, minus equivalence), `tests/mcp/match.test.ts` (new, minus preview), `tests/mcp/tools/match-refusals.test.ts` (new, three tools), `tests/mcp/cursor.test.ts`, description assertions in `tests/mcp/tools/transactions.test.ts` / `compare-spending.test.ts`.
   - **Commit 3:** `feat: preview a match month by month with the rows it misses`. Files: `src/core/contracts.ts` (`flagMatch`), `src/core/transactions.ts`, `src/core/calendar.ts`, `src/core/match-preview.ts` (new), `src/storage/match-sql.ts` (flag columns), `src/storage/transactions.ts` (`flagMatch`), `src/mcp/tools/transactions-format.ts` (`export formatGroup`), `src/mcp/tools/preview-spending-group.ts` (new), `src/mcp/tools/preview-spending-group-format.ts` (new), `src/mcp/server.ts`, `tests/core/match-preview.test.ts` (new), `tests/core/calendar.test.ts`, `tests/storage/match.test.ts` (equivalence), `tests/mcp/match.test.ts` (preview part), `tests/mcp/tools/match-refusals.test.ts` (preview rows), `tests/mcp/tools/preview-spending-group.test.ts` (new), `tests/mcp/server.test.ts`, the fake stubs in `tests/mcp/tools/{transactions,compare-spending,transaction-details}.test.ts`.
   - **Commit 4:** `docs: record the match filter and preview decisions` (body: `Closes #48`). Files: `docs/adr/0015-structured-match-filter-evaluated-in-sql.md`, `docs/adr/0016-preview-spending-group-mirrors-summarize.md`, `docs/adr/README.md`, `README.md`, plus any Stryker-driven test additions.
   - Never stage `CHANGELOG.md`, `.github/workflows/`, or anything outside these lists without a reason in the report.
5. **Bug review:** run the `plan-finish-line` reviewer brief against `git diff origin/main...HEAD`, split into file groups per the brief's size table (core / storage / mcp / tests / docs), without consulting this plan or the issue. Pay attention to: NULL handling in every SQL fragment, parameter order across the CTE and outer clauses, the nested-quantifier scanner on escapes and character classes, and anything in the preview that totals money outside `groupRows`.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** `git push -u fork HEAD` (remote `fork` = `https://github.com/marcusxavier-scrumlaunch/cata-centavo.git`). Then `flagrare:open-pr` as a cross-repo PR shaped like the recent ones (`gh pr view 37 --repo MarcusXavierr/cata-centavo --json title,body`): body in a local `48-pr-body.md` outside the repo (Summary / Code / Testing, humanized, no local paths), containing `Closes #48` and mentioning: the `match` wire shape and its conditions; that it is ANDed with existing filters in the three tools and paging/totals stay in SQL; the regex function and policy (200 chars, no backreferences/lookarounds/nested quantifiers, overlapping alternation not caught); NULL-safe exclusions; `previewSpendingGroup` (window, `cardsBy` default `"date"` unlike the summary, month equality with `summarizeTransactions`, near-miss blocks); no migrations; ADR-0015/0016; that #45 consumes `src/core/transaction-match.ts`; the #50 merge order. Then `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:feat/48-match-and-preview --title "feat: structured match filter for the transaction tools, and previewSpendingGroup" --body-file 48-pr-body.md`. If the push is refused, stop after the local commits and report the exact commands.
9. **Ticket:** no board step. Confirm the PR body contains `Closes #48` and record it in the report.
10. **Post-PR verification:** with `N` = the new PR number, `gh pr view N --repo MarcusXavierr/cata-centavo --json closingIssuesReferences,mergeable,statusCheckRollup`. Expect `closingIssuesReferences` to include issue 48 (if empty, fix the body with `gh pr edit N --repo MarcusXavierr/cata-centavo --body-file 48-pr-body.md` and re-check). Expect `mergeable` to be `MERGEABLE`. `CONFLICTING` means #50 (or #39) landed meanwhile: rebase per "Rebase notes", re-run the Basic Package, `git push --force-with-lease fork HEAD`, re-check. Wait for `statusCheckRollup` to settle (`gh pr checks N --repo MarcusXavierr/cata-centavo --watch`). A red check from this branch gets fixed (Basic Package → `fix:` commit → push). A check that is also red on `origin/main` is reported, not fixed.

Final report: PR URL, `Closes #48` present, `closingIssuesReferences`/`mergeable`/checks state from step 10, the base the branch was rebased on (with or without #50), each review finding applied or rejected with its reason, every `N/A`.
