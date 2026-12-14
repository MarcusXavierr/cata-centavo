# Search and flexible grouping for transactions: implementation plan (#26)

**Goal:** `listTransactions` and `summarizeTransactions` accept an optional `search`. `summarizeTransactions` also accepts an optional `groupBy` (`category` | `month` | `merchant` | `counterparty` | `account`). Every group, under every grouping, reports `spent` and `received`, so per-merchant and per-month questions are answered by the server in integer cents and the model never has to add up raw rows.

**Inputs:** issue #26, the intake brief, and the user's final answers to Q1–Q9 (all the brief's recommended options). Branch `feat/26-search-and-grouping`, base `origin/main` @ `ed3f02e`.

**Runtime:** use Node 26, the default `node` (`node --version` → `v26.x`). Ignore the `nvm use` / Node 24 instructions in CLAUDE.md for this work; the user requires 26. One check stays: a run that prints `tests 0` executed nothing and counts as a failure.

---

## What exploration established (grounding)

- `src/core/aggregate.ts:37` `aggregate(rows, today)` groups on `row.category` in a `Map`. `addToGroup` sums the **signed** `totalCents` of every row. `addToTotals` sends rows dated after `today` to `upcoming`, skips `isSelfTransfer` rows, and otherwise adds to spent/received. Groups are sorted by `abs(total)` desc, ties broken by key. `sampleIds` holds the 10 largest rows by absolute amount. Because `total` includes income, self-transfers and upcoming rows, group totals never add up to `spentCents`. That is why Q1 adds per-group `spent`/`received`.
- `src/mcp/tools/transactions.ts` is 253 lines, over the `max-lines` 250 warning. It redeclares `dateInput`, `categoryInput`, `validateRange`, `validationMessage` and `toFilter`. `list-transactions.ts:14-26` redeclares `listTransactionsInput` even though `transaction-input.ts` already exports one (only its helpers are imported). This duplication is the reason for Q9.
- `src/storage/transactions.ts:127` `buildQuery` puts cheap filters inside the CTE (`conditions[]` + `parameters[]`, helpers `addAmountFilters`/`addAccountFilters`/`addKeysetFilter`) and keeps the derived category filter outside. `description_norm TEXT NOT NULL` and `document TEXT` (digits only, indexed) are on `transactions`.
- `src/mcp/cursor.ts:54` `fingerprint` hashes every `TransactionFilter` key except `limit`/`after`, with `stableValue` handling nested objects. A new `search` key on `TransactionFilter` therefore joins the cursor without touching `cursor.ts`. It only needs a test.
- `src/core/description.ts:65` `normalizeDescription` is the function that wrote `description_norm`. `normalizeDescription("LTDA") === ""`, so an empty term is a real case. `src/core/counterparty.ts:9` `isDocument` checks for length 11 or 14.
- `src/cli/dispatch.ts:11` has the closed-vocabulary pattern: a `const` object plus a derived union, never `enum`.
- `tests/fakes/fake-source.ts` builds a **real in-memory SQLite** `TransactionStore` behind `createTransactionReader`, and `tests/mcp/server.test.ts:51` already calls a tool through `createServer` + `InMemoryTransport`. That is the e2e harness: the real assembled MCP server over the protocol, against the real SQL. It is the only harness where `search` actually filters. `recordingStore` in `tests/mcp/tools/transactions.test.ts` ignores everything except `after`/`limit`.
- Tests to extend, not duplicate: `tests/core/aggregate.test.ts`, `tests/storage/transactions.test.ts` (`QUERY_CASES` table, `SEED`), `tests/mcp/tools/transactions.test.ts` (`PARAMETER_CASES` table, covers both tools), `tests/mcp/cursor.test.ts`, `tests/mcp/server.test.ts`. One new test file for the one new core module.
- Lint sensors: `max-lines` 250, `max-lines-per-function` 50, `complexity` 6, `max-params` 4, `max-statements` 16 (warnings). `local/complexity-ceiling` 7 is an **error**. dependency-cruiser: `core/` imports nothing from storage/mcp/pluggy and no npm package. No orphans.

## Decisions carried into the design (user-final)

| # | Decision |
|---|---|
| Q1 | Every group under every grouping, the default `category` included, gains `spent` and `received`. `total`/`count`/`sampleIds` and group order stay exactly as they are today. |
| Q2 | Self-transfers and card bill payments stay in their key's group, counted in `total`/`count`, and are left out of `spent`/`received`. Upcoming rows likewise count in `total`/`count` but not in `spent`/`received`, the same rule as the top-level totals. Ranking uses `spent`. |
| Q3 | Fixed cap N = 20, for `merchant` and `counterparty` only. Rank by `spent` desc, ties by key. One "others" group sums spent/received/total/count, with `sampleIds` = the 10 largest rows across everything folded into it. |
| Q4 | `normalizeDescription(term)`, then `instr(t.description_norm, ?) > 0`. Reject at validation when the normalized term is empty (`"LTDA"`, `"SA"`). |
| Q5 | Search looks only at `description_norm`, plus `document` when the term is a CPF/CNPJ. |
| Q6 | Strip `.`, `-`, `/` and spaces. If only digits are left and `isDocument` holds (11 or 14 digits), match `document` exactly and skip the description. |
| Q7 | The key field is named after the axis, plus `label`. month → `{month: "2026-01", label: "2026-01"}`. merchant → `{merchant: <description_norm>, label: <same>}`. counterparty → `{counterparty: <document>, label: <most recent counterparty_name>}`; a null document becomes one group `{counterparty: null, label: "Sem contraparte"}`. account → `{accountId, label: "<institution> · <name>"}`. The response echoes `groupBy` at the top level. month sorts chronologically; merchant/counterparty/account sort by spent. |
| Q8 | Generalize `src/core/aggregate.ts`: export `GROUP_BY` (const object + union) and `aggregate(rows, today, groupBy = GROUP_BY.category)` with a per-axis key selector. Cap/others is a pure exported function in the same file, which #27 compareSpending will reuse. |
| Q9 | One shared filter schema in `transaction-input.ts`, `search` included, used by both tools. `formatResponse`/`formatGroup` move to a new `src/mcp/tools/transactions-format.ts`. The decisions are recorded as MADRs (ADR-0002 grouping, ADR-0003 search), and prd.md open-decision 4 gets a dated note. |

### Small calls this plan makes (inside the user's decisions, flagged for review)

1. **Default `category` keeps its current group order**, `abs(total)` desc. Q7's "others by spent" covers the new axes only, because Q1 requires existing fields, ordering included, to stay identical.
2. **`groupBy` is echoed on every response**, including `"category"` when the caller omitted it. Q1's reasoning: one response shape, and additive fields break no client.
3. **The "others" group is the last element of `groups`:** `{others: true, label: "Outros", groupCount: <folded groups>, spent, received, total, count, sampleIds}`, with no axis key. Putting it in `groups` means a plain sum over `groups` still equals the top-level `spent`, which is exactly what the AC "totals still add up" asks for. It appears only when there are more than 20 groups.
4. **Counterparty label fallback:** the most recent non-null `counterparty_name` (by `localDate`, then `id`). If every row for that document has a null name, use the document itself.
5. **Months with no rows produce no group.** No zero-filling: nothing in the issue asks for it, and no month in a real wallet is empty.
6. **Equivalent searches share a cursor.** `"ifood"` and `"IFOOD"` normalize to the same filter, so the fingerprint accepts the cursor. A different normalized term, or text vs document, is refused (AC).
7. **The core search is a parsed value on `TransactionFilter`:** `search?: { kind: "text"; term: string } | { kind: "document"; document: string }`. Storage gets the already-normalized term and parses nothing itself.

---

## Acceptance Tests

They are written behavior-first against the public surface (MCP tool calls and the JSON they return), following `testing-philosophy`. AT1 is the e2e floor: the real assembled server over the MCP protocol against the real SQLite query. AT2–AT5 are tool-level integration tests through `handleSummarizeTransactions`/`handleListTransactions`. Only the store or source is faked, so the zod boundary, cursor, aggregation and formatting all run for real. Unit and storage tests that support them are listed per task and are not ATs.

**AT1 (e2e): "A text or CNPJ search returns exactly the matching rows, and `summarizeTransactions` totals them the same way `listTransactions` lists them."**
Through `createServer({source: fakeSource({transactions})})` + `InMemoryTransport` (pattern at `tests/mcp/server.test.ts:51`), seed a wallet whose descriptions include `IFOOD`, `iFood *Restaurante`, `ifood.com` and `PAG*IFOOD` (each with `descriptionNorm` = `normalizeDescription(description)`, as the mapper would write it), non-matching rows (`MERCADO EXTRA`, `UBER`), and two PIX rows carrying document `12345678000190` with unrelated descriptions.
- `listTransactions {search: "ifood"}` returns exactly the four iFood ids and nothing else.
- `listTransactions` with `search: "12.345.678/0001-90"` and with `search: "12345678000190"` each return exactly the two PIX rows.
- `summarizeTransactions` with the same range and `search: "ifood"` reports a `spent` equal to the sum of the magnitudes of the listed rows (compared as decimal strings), and its groups' `count`s sum to the number of listed rows.

**AT2: "A search that normalizes to nothing is refused, and a cursor is bound to its search."**
- `search: "LTDA"` (and `"SA"`, `"   "`) on both tools returns `isError: true` with a message naming `search`, and no query is issued.
- Page 1 of `listTransactions {search: "ifood", limit: 1}` returns a cursor. Reusing it with `search: "uber"` is refused with the existing "cursor does not match these filters" text. Reusing it with the same `search` pages forward without repeating or skipping a row.
- `search` reaches the query on both tools: an entry in the existing `PARAMETER_CASES` table asserts the recorded filter carries the parsed `{kind: "text", term: "IFOOD"}` / `{kind: "document", document: "12345678000190"}` (the CLAUDE.md "every parameter reaches the request" rule).

**AT3: "Without `groupBy`, the response is the one clients get today, plus per-group `spent`/`received` that add up to the top-level figures."**
With a fixed set of rows (purchase, refund, income, own-account transfer, card bill payment, future instalment, uncategorized row), call `summarizeTransactions` without `groupBy`. Assert:
- Every group keeps exactly the current `category`, `label`, `total`, `count`, `sampleIds`, and the current order. The expected values are hard-coded literals captured from `main` before the refactor, so the test is a real regression guard.
- Each group now also has `spent`/`received`. Their sums equal the top-level `spent`/`received`. The own-transfer and bill-payment groups are still listed with `spent: "0.00"`, `received: "0.00"`.
- The top-level `spent`, `received`, `upcoming`, `accountsCovered` and `dataThrough` are unchanged, and the response carries `groupBy: "category"`.

**AT4: "Each grouping keys by its axis, labels it for a human, and still adds up, with self-transfers and bill payments kept out of spending."**
A table test over all five axes on one fixture spanning 2026-01-01 → 2026-06-30 (two accounts, documents present and absent, a self-transfer and a card bill payment in March):
- For every `groupBy`: `Σ group.spent === spent`, `Σ group.received === received`, `Σ group.count ===` number of rows in the range, and the response echoes `groupBy`.
- `month`: exactly six groups `2026-01`…`2026-06` in chronological order. The March group's `count` includes the self-transfer and bill payment, and its `spent` excludes them.
- `counterparty`: rows without a document land in one `{counterparty: null, label: "Sem contraparte"}` group. A document's label is its most recent `counterpartyName`.
- `account`: `{accountId, label: "<institution> · <name>"}` from the loaded accounts.
- An invented `groupBy: "day"` is refused at the boundary.

**AT5: "Grouping by merchant returns the top 20 by spending plus one 'others' group, and the totals still add up."**
With 25 distinct merchants of distinct spend (two tied, to pin the tie-break by key) plus income on some of them, `summarizeTransactions {groupBy: "merchant"}` returns 21 groups: the 20 largest by `spent` desc, then `{others: true, label: "Outros", groupCount: 5, ...}`, whose spent/received/total/count are the sums of the five folded merchants and whose `sampleIds` are the 10 largest rows among them. `Σ spent` over all 21 equals the top-level `spent`. With exactly 20 merchants there is no others group. The same cap applies to `groupBy: "counterparty"` (one table row), and not to `month` (a 24-month range returns 24 groups).

---

## Design patterns

- **Strategy (table-driven), the per-axis grouping config in `core/aggregate.ts`.** `GROUP_BY` maps each axis to `{ key(row), name?(row), order, capped }`. The accumulation and the spent/received/self-transfer rule exist once, and an axis is one table entry, not another `switch` arm. That keeps `aggregate` under the complexity ceiling and gives #27 the same vocabulary to import.
- **Pure function for cap/others (`capGroups`).** It works on the internal group state, which still has its rows, so the others bucket can pick the 10 largest rows overall rather than the 10 largest of each folded group. It is exported, side-effect free and unit-testable, and #27 reuses it.
- **Value object for the search term (`parseSearch` in new `src/core/transaction-search.ts`).** One pure function turns raw input into `{kind: "text", term} | {kind: "document", document} | null`. Validation (zod refine), the filter, the cursor fingerprint and SQL all consume that one parsed value. It lives in core because it composes two core rules (`normalizeDescription`, `isDocument`) and has no I/O.
- **Shared schema fragment (`transaction-input.ts`).** One zod object of filter fields, which `listTransactionsInput` and `summarizeTransactionsInput` each `.extend()` (`limit`/`cursor` vs `groupBy`), plus one `toTransactionFilter`. This removes the duplication that would let `search` be declared in one tool and forgotten in the other.
- **Formatter split (`transactions-format.ts`)**, following `bill-summary-format.ts`. Per-axis label resolution is a `Record<GroupBy, (group, context) => label>` lookup, which keeps it out of the tool handler and its line budget.

No Repository/Facade changes: `TransactionStore.query(filter)` already is the seam, and only its filter grows.

---

## Tasks (TDD: red, green, refactor; extend existing test files, prefer table tests)

**Task 0: capture the regression baseline.** Before touching code, run `summarizeTransactions` without `groupBy` on the AT3 fixture on the current `main` code and write the literal expected groups into the AT3 test. Commit nothing yet.

**Task 1: `parseSearch` (core).** New `src/core/transaction-search.ts` + `tests/core/transaction-search.test.ts`, as one table: `"ifood"` → text `IFOOD`; `"iFood *Restaurante"` → text `IFOOD *RESTAURANTE` (or whatever `normalizeDescription` yields; assert against `normalizeDescription`, not a hand-copied string); `"PAG*IFOOD"` → text `IFOOD`; `"12.345.678/0001-90"`, `"12345678000190"`, `"123.456.789-09"`, `" 123 456 789 09 "` → document; `"1234567890"` (10 digits) → text; `"LTDA"`, `"SA"`, `""` → `null`. Export the `TransactionSearch` type. Add `search?: TransactionSearch` to `TransactionFilter` in `src/core/contracts.ts`. Expect a trivial merge with #30 here.

**Task 2: storage.** In `src/storage/transactions.ts`, add `addSearchFilter(conditions, parameters, filter.search)` inside the CTE: text → `instr(t.description_norm, ?) > 0`, document → `t.document = ?`. Extend `SEED` with an iFood row and a row carrying a document, and add `QUERY_CASES` entries "filters by normalized description substring", "filters by exact document" and "a document search ignores a description containing the same digits". Leave `cursor.ts` alone. Add one `tests/mcp/cursor.test.ts` case: "rejects a cursor issued for a different search".

**Task 3: shared input (Q9 refactor).** In `transaction-input.ts`, export the filter-fields object with `search: z.string().refine(value => parseSearch(value) !== null, "must contain a word or a CPF/CNPJ once accents, case and legal suffixes like LTDA are set aside").optional()`, then `listTransactionsInput = fields.extend({limit, cursor}).superRefine(validateRange)`. `toTransactionFilter` adds `search` with the existing `exactOptionalPropertyTypes` spread pattern. Delete the redeclared schema and helpers from `list-transactions.ts` and `transactions.ts`. The existing suite must stay green with no test edits; that is the proof that this step is a refactor. Check that the `tools/list` JSON schema still exposes `search` as a string (use the existing server test).

**Task 4: generalize `aggregate` (Q1, Q2, Q8).** In `src/core/aggregate.ts`:
- `export const GROUP_BY = { category: "category", month: "month", merchant: "merchant", counterparty: "counterparty", account: "account" } as const` and `export type GroupBy`.
- The group type becomes generic: `key: string | null`, `name: string | null`, `spentCents`, `receivedCents`, `totalCents`, `count`, `sampleIds`, plus an others variant `{kind: "others", groupCount, ...money, sampleIds}`. `CategoryGroup` is renamed, and its two consumers (the formatter and `aggregate.test.ts`) are updated.
- Per-group spent/received reuse the exact classification `addToTotals` uses (upcoming → neither; `isSelfTransfer` → neither; sign → spent/received). Factor it into one `classify(row, today)` so both levels share it and cannot drift apart.
- Order by axis: category `abs(total)` desc (unchanged); month by key asc; others by `spentCents` desc, ties by key.
- `capGroups(states, 20)` applies when the axis is `capped`.
- `tests/core/aggregate.test.ts` gets new table rows: per-group spent/received; the self-transfer group has spent 0; the upcoming row is out of spent; the month key is `localDate.slice(0, 7)`; null document → null key; the most recent name wins; the cap has 20 → no others, 21 → others with groupCount 1, a tie broken by key, and others' sampleIds are the overall top 10. The existing cases stay. Afterwards run `npm run mutation` per CLAUDE.md (it changes `src/core`) and either kill the survivors or justify them. It is not a gate.

**Task 5: format split + `summarizeTransactions` wiring.** Create `src/mcp/tools/transactions-format.ts` holding `formatResponse` and the per-axis label lookup (category → `categoryById(...).pt` / `"Uncategorized"`; month/merchant → key; counterparty → name ?? document ?? `"Sem contraparte"`; account → `` `${institution} · ${name}` `` from `loaded.accounts`; others → `"Outros"`). Every group gets `spent`/`received` via `toDecimal`, and the top level gets `groupBy`. In `transactions.ts`, add `groupBy: z.enum([...Object.values(GROUP_BY)])` (zod 4 accepts the values array; keep the literal union type) to the shared fields' extension, pass it to `aggregate`, and update `SUMMARIZE_TRANSACTIONS_DESCRIPTION` with the 3-part template: a new "Use this tool when" line per question type ("how much at one merchant", "month-by-month evolution", "which counterparties/accounts"), plus a Returns line explaining `spent`/`received` per group, the cap and "Outros". Write AT3, AT4 and AT5 here (red first).

**Task 6: `listTransactions` wiring.** `search` already flows through the shared schema and filter. Update `LIST_TRANSACTIONS_DESCRIPTION` (search by merchant text or CPF/CNPJ; the cursor is bound to it) and remove the stray blank bullet line while there. Write AT2.

**Task 7: e2e + docs.** Add AT1 to `tests/mcp/server.test.ts`. Update the `summarizeTransactions`/`listTransactions` lines in `README.md` (around lines 140–141). Record the decisions as MADRs, one per file, status accepted: `docs/adr/0002-transaction-grouping-axes.md` (the `groupBy` axes, per-group spent/received, the self-transfer rule unchanged, the cap of 20 + "Outros" on merchant/counterparty, logic in `core/aggregate.ts`; it supersedes ADR-0001's category-only grouping) and `docs/adr/0003-transaction-text-search.md` (`search` as normalized substring on `description_norm` or exact CPF/CNPJ, empty normalized term rejected, `counterparty_name` not searched). ADR-0001 is not edited, because accepted records are immutable. Add `docs/adr/README.md` as the index. Add a dated note under `docs/prd.md` open-decision 4 ("Reopened and extended 2026-12-13: …"). Run prose (README, docblocks, ADR) through the `humanizer` skill per CLAUDE.md. CHANGELOG is written at release and stays untouched.

**Out of scope:** `counterparty_name` search (Q5), a `maxGroups` parameter (Q3), SQL `GROUP BY`, zero-filled months, any change to `server.ts` (no new tool).

## Risks found during exploration

- **Changing the group type touches every consumer of `CategoryGroup`.** Today that is only `transactions.ts` and `aggregate.test.ts` (grep before renaming). #27 will consume the new type, so get the exported names right once.
- **A zod refine/transform on `search` vs the MCP JSON schema.** A `.transform` can change what `tools/list` advertises. Prefer `search` as a refined `z.string()` that `toTransactionFilter` parses again (the `null` result is unreachable after validation, so narrow it without a defensive throw). If a `.transform` turns out cleaner, first check in `tests/mcp/server.test.ts` that the `tools/list` schema still advertises `search` as a string.
- **Line and complexity budgets.** `transactions.ts` must end under 250 lines after the split. `aggregate.ts` grows to roughly 200; if it nears 250, the cap function may move to `aggregate-cap.ts`, but only on the sensor's evidence. `local/complexity-ceiling` 7 is an error, so per-axis branching must stay in lookup tables.
- **Parallel branches:** #30 (new core module + tool) and #28 (Pluggy layer + tool) touch `server.ts`, `README.md`, `CHANGELOG.md` and possibly `contracts.ts`. #26 merges first, so expect them to rebase onto it. #26's `contracts.ts` hunk is confined to `TransactionFilter`.
- **e2e fixture realism:** the fake bank does not run the mapper, so each AT1 row must set `descriptionNorm` with `normalizeDescription(description)`. A hand-typed norm would test a world the cache never contains.

---

## Finish Line

Base branch: `main` (compare against `origin/main`) · Branch: `feat/26-search-and-grouping` · Ticket: GitHub issue `#26` (no project board)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted
files this plan created or modified. Nothing else.

### Basic Package
Run in CI order (`.github/workflows/ci.yml`): typecheck → lint → deps → tests. User rule: tests **and** lint run before every commit.

1. **Tests:** first the files this change touches: `node --test tests/core/transaction-search.test.ts tests/core/aggregate.test.ts tests/storage/transactions.test.ts tests/mcp/cursor.test.ts tests/mcp/tools/transactions.test.ts tests/mcp/server.test.ts`. Then the CI command over the whole suite: `set -o pipefail; npm test 2>&1 | tee test-output.txt` followed by `grep -qE "^(#|ℹ) tests [1-9]" test-output.txt` (CI's guard against a silent `tests 0`). All pass.
2. **Lint / format:** `npx eslint <changed .ts files under src/ and tests/> --format ./tools/eslint-formatter-agent.js`. Errors fail. Warnings are sensors: fix the ones in the changed files (max-lines, complexity, max-params) unless fixing one would mean a change outside this plan's scope; in that case report it.
3. **Static analysis:** `npm run typecheck` (tsc over the whole project; it cannot be narrowed) and `npm run deps` (dependency-cruiser, whole graph by design). Fix every error in the changed files.
   - N/A: `npm run build` and the `floor` job (build steps, excluded from the Basic Package). `npm run coverage` is a report and not a gate. `npm run mutation` is not run by CI; it belongs to Task 4 and is not repeated here.

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and
confirm the problem is real, comes from this branch, and that the fix respects the project's
rules. Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding
you did not verify, and never reject one unread.

4. **Implementation review:** stage the changed files by name (never `git add -A` / `.`). Run `flagrare:implementation-review`. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit the feature** (Conventional Commits, as in `git log`). Two commits:
   - `docs: plan search and grouping for transactions` (only `docs/plans/2026-12-13-search-and-grouping-plan.md`)
   - `feat: search transactions and group them by month, merchant, counterparty or account`, with body `Closes #26` and the evidence for the empty-search guard (`normalizeDescription("LTDA") === ""`), per CLAUDE.md's "evidence goes in the commit message".
5. **Bug review:** load `skill_view(name="plan-finish-line", file_path="reviewer-brief.md")` and run its Brief against `git diff origin/main...HEAD`, one pass per file group if the diff is over 100 lines (core / storage / mcp / tests+docs). Do not consult this plan or the issue while reviewing, as the brief requires.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: …`).
8. **PR:** `flagrare:open-pr`. Push `feat/26-search-and-grouping` to `origin` and open the PR against `main`. The PR body contains `Closes #26`.
9. **Ticket:** the PR body contains `Closes #26`. There is no board column to move, because the repo has no project board.
