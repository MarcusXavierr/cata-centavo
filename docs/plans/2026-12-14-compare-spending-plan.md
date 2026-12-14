# compareSpending: explain what changed between two periods. Implementation plan (#27)

**Goal:** a new MCP tool, `compareSpending`, takes two date ranges (`periodA`, `periodB`), one `groupBy` axis and the same non-date filters as `summarizeTransactions`. It returns, per group, the spending in each period, the absolute change and the relative change, sorted by absolute change. A group with spending in only one period is labelled `new` or `gone`, not reported as ±100%. The response says how many days each range covers and what was spent per day. All sums are in integer cents on the server, so the model never subtracts or matches groups itself.

**Inputs:** issue #27, the intake brief, Marcus's final answers 27-Q1…Q5 (the brief's recommended options), and the intake's own calls, accepted as listed in the brief. Branch `feat/27-compare-spending`, base `origin/main` @ `76eca92` (0.4.0).

**Naming rule:** the aggregate tool is `summarizeTransactions` (renamed in 0.4.0). The old name never appears in code, descriptions, docs or tests, including the ADR (the issue's AC is quoted with the new name).

---

## What exploration established (grounding)

- `src/core/aggregate.ts` (277 lines, already past the `max-lines` 250 warning) does everything in one pass: `classify(row, today)` (ADR-0002's single spent/received rule: upcoming → neither, `isSelfTransfer` → neither, sign otherwise), a private `Map<key, GroupState>`, the private `AXES` table (key, name, compare, capped), then `capGroups(ordered, {limit, name})` at line ~180. **`aggregate()` always returns capped groups for merchant/counterparty**, so comparing two `aggregate()` results would mark a merchant that sat in A's "Outros" as `new` in B. The comparison needs the uncapped per-period states.
- `capGroups` takes one period's `GroupState[]` (rows inside), so it cannot fold paired groups. Only `GROUP_CAP` and the others-bucket idea carry over.
- dependency-cruiser has `no-circular` with `tsPreCompilationDeps: true`, so type-only imports count. Any split of `aggregate.ts` must be one-directional.
- `src/mcp/tools/transactions.ts:104-169` holds `oneCurrency`, `currenciesIn`, `currencyError`, `unavailableRefusal`, `messageOf`, all private. `compareSpending` needs them verbatim.
- `src/mcp/tools/transactions-format.ts` holds private `KEY_FIELDS` and `LABELS` (`LabelOf = (group: KeyedGroup, accounts) => string`; the label functions read only `key` and `name`).
- `src/mcp/tools/transaction-input.ts`: `transactionFilterFields` (dates + `categories`, `min/maxAmountCents`, `accountType`, `accountSubtype`, `search`), `validateRange`, `validationMessage` (joins the zod path with `.`, so a nested error reads `periodB.endDate`), `toTransactionFilter(input, accounts)`. `dateInput` is private.
- `daysBetween(from, to)` is exported from `src/core/recurring-cadence.ts:105` and imported by `recurring-payments.ts:3`. `src/core/date.ts` (29 lines) has `localDayOf`/`todayIn`.
- `src/mcp/format.ts`: `toDecimal(cents)`, `prune` (drops `null`/`undefined` keys, so absent, never `null`, is what tests assert).
- `src/mcp/server.ts:40` `REGISTRARS`; `tests/mcp/server.test.ts:30` asserts the ordered tool list and the `summarizeTransactions` `groupBy` enum; `:89` is the e2e pattern (`createServer({source: fakeSource({transactions})})` + `InMemoryTransport`, real in-memory SQLite, so date ranges and filters really filter).
- `tests/mcp/tools/transactions.test.ts`: `depsWith()` + `recordingStore` capture every `TransactionFilter` passed to `reader.query` (the "every parameter reaches the request" proof). Its store ignores `from`/`to`, so range behaviour belongs in the e2e test.
- Analogous split: `recurring-payments.ts` (+ `-format.ts`, + `core/recurring-payments.ts`) with a `TOOL` constant and a `prepare()` step that keeps the handler under the complexity ceiling.

## Decisions carried into the design (Marcus, final)

| # | Decision |
|---|---|
| Q1 | Compare **spent** only, using ADR-0002's `classify`. `new` = spentA 0 and spentB > 0; `gone` = the reverse; a group with zero spent in both periods is omitted. |
| Q2 | Input: `periodA`/`periodB` objects `{startDate, endDate}`, `groupBy` (default `category`, echoed), and the shared non-date filters of `summarizeTransactions` (`categories`, `search`, `accountType`, `accountSubtype`, `minAmountCents`, `maxAmountCents`) applied to both periods. Results match two `summarizeTransactions` calls with the same filters. |
| Q3 | Group both periods **without** the cap, join by key, sort by absolute change (ties by key), keep the top 20, fold the rest into one `Outros` (last) with A/B totals, change and `groupCount`. `aggregate.ts` exports an uncapped entry point; `aggregate()` behaviour unchanged. |
| Q4 | `days` per period (inclusive) and `spentPerDay` per period at the top level (decimal string). Group changes are real amounts, never scaled. |
| Q5 | ADR **0006** records the comparison rules. |

Intake calls accepted with the brief: tool/file names; one `reader.load`, two `reader.query` (one per period, same non-date filters), one `today`, one `dataThrough`; periods may overlap and need not be chronological (A is the base, B the comparison); inclusive days = `daysBetween(start, end) + 1`; change = `spentB − spentA`; percent from integer cents, one decimal, half away from zero, omitted for new/gone; ties by key with the null key first (ADR-0002 `sortKey`); per-period `upcoming` when non-zero; labels from the same `LABELS` table, counterparty name = most recent across both periods; `daysBetween` moves to `src/core/date.ts`.

### Small calls this plan makes (inside Marcus's decisions, flagged for review)

1. **The cap applies where `summarizeTransactions` caps: merchant and counterparty.** Category, month and account lists are never folded, the same as ADR-0002. Q3's "keep top 20" is read through the intake recommendation it accepted ("keep top 20 for merchant/counterparty"). The limit comes from one exported `groupLimit(groupBy)` in `aggregate.ts`, so the two tools cannot drift.
2. **Every axis is sorted by `|change|` desc**, month included (no chronological order in a comparison), ties by key with the null key first. `Outros` is always last.
3. **Rounding rules (fixed):**
   - `spentPerDay` = `spentCents / days` rounded to whole cents, half up (spent is never negative, so half up = half away from zero), in integer arithmetic: `Math.floor((2 * spentCents + days) / (2 * days))`, rendered with `toDecimal`. 100 cents / 3 days → `"0.33"`; 200 / 3 → `"0.67"`; 50 / 100 → `"0.01"`.
   - `changePercent` = `(spentB − spentA) / spentA × 100` in tenths of a percent, half away from zero, in integer arithmetic on the magnitude: `tenths = Math.floor((2 * |change| * 1000 + spentA) / (2 * spentA))`, sign re-applied, rendered `"12.5"`, `"-66.7"`, `"0.0"`. Core returns integer tenths; a new `toPercent(tenths)` in `src/mcp/format.ts` renders it (next to `toDecimal`, which it mirrors). Safe-integer headroom: `|change| * 2000` stays below 2^53 for any change under ~4.5 × 10^12 cents.
   - Omitted (null → pruned) on `new` and `gone` groups (Q5; for `gone` even though −100% is computable), and on `Outros` or the top-level change whenever its spentA is 0.
4. **Status field:** every keyed group carries `status: "new" | "gone" | "changed"`; `"changed"` covers an equal non-zero spend too (`change: "0.00"`). `Outros` has no status.
5. **Response shape** (field names fixed here so tests and format agree):
   ```
   { groupBy, currency,
     periodA: { from, to, days, spent, spentPerDay, upcoming? }, periodB: { ...same },
     change, changePercent?,
     groups: [ { <keyField>: key, label, status, spentA, spentB, change, changePercent? }, ...,
               { others: true, label: "Outros", groupCount, spentA, spentB, change, changePercent? } ],
     accountsCovered, dataThrough: [{ connectionId, through }] }
   ```
   `<keyField>` and `label` come from the shared `KEY_FIELDS`/`LABELS`. No `sampleIds`, `received` or `total` per group: spent-only (Q1), and `listTransactions` with `search` is the drill-down. Invariants: `Σ groups.spentA = periodA.spent`, `Σ groups.spentB = periodB.spent`, `Σ groups.change = change`.
6. **The null key joins like any other key** (`Uncategorized`, `Sem contraparte` compare against each other across periods).
7. **Range errors name the period:** `validateRange` runs on each period object, so the message reads `Invalid transaction filters: periodB.endDate must not be before startDate.` There is no cross-period validation.
8. **`aggregate.ts` split to get under 250 lines** (it is at 277 and grows): the group types (`GroupMoney`, `KeyedGroup`, `OthersGroup`, `TransactionGroup`, `GroupState`), `GROUP_CAP` and `capGroups` with its private helpers (`toKeyedGroup`, `nameOf`, `toOthersGroup`, `moneyOf`, `compareSampleRows`) move verbatim, Stryker comments included, to a new `src/core/group-cap.ts` that imports only `DerivedTransaction`. `aggregate.ts` imports from it and re-exports those names, so every existing `import … from "core/aggregate.ts"` (ADR-0002's promise to #27) keeps working and the dependency is one-way. If the re-export trips a lint rule, update the two consumers' imports instead.
9. **Shared tool guards** move from `transactions.ts` to a new `src/mcp/tools/transaction-guards.ts` (`oneCurrency`, `currencyError`, `unavailableRefusal`, `messageOf`; `currenciesIn` stays private there). Verbatim move; the existing `transactions.test.ts` passes untouched, which is the refactor proof.

---

## Acceptance Tests

Written behavior-first against the public surface (MCP tool calls and the JSON they return), per `testing-philosophy`. AT1 is the e2e floor: the assembled server over the MCP protocol against the real in-memory SQLite, where ranges and filters really filter. AT2–AT5 are tool-level integration tests through `handleCompareSpending` with only the store/source faked, so zod, both queries, the real aggregation, the comparison and the formatter run for real. Expectations assert absent keys, never `null`. Pure core table tests that support them are listed per task and are not ATs.

**AT1 (e2e): "compareSpending's change equals the difference of two summarizeTransactions calls, a merchant seen only in B is new with its total, and each period says how many days it covers."** (`tests/mcp/server.test.ts`)
Seed one account with October rows (31 days) and Nov 1–15 rows (15 days) across merchants `IFOOD` (both periods), `UBER` (October only), `NETFLIX` (November only), plus a self-transfer, a card bill payment and an income row. Through `client.callTool`:
- `compareSpending {periodA: Oct, periodB: Nov 1–15, groupBy: "merchant"}`, and `summarizeTransactions` once per period with the same `groupBy`.
- Top-level `change` (as cents) = `spent(B) − spent(A)` from the two summarize payloads; `periodA.spent`/`periodB.spent` equal each summarize `spent`.
- `NETFLIX` is `{merchant: "NETFLIX", status: "new", spentA: "0.00", spentB: <its total>, change: <its total>}` with no `changePercent` key; `UBER` is `gone` with no `changePercent`.
- `periodA.days === 31`, `periodB.days === 15`, `spentPerDay` per period follows the rounding rule.
- The tool list contains `compareSpending` right after `listTransactions`, and its `groupBy` schema enum is the five axes.

**AT2: "Every shared filter reaches both period queries unchanged, and each query covers exactly its own range."** (`tests/mcp/tools/compare-spending.test.ts`, `PARAMETER_CASES`-style table with `depsWith()`/`recordingStore` copied from the `transactions.test.ts` pattern or imported if exported)
- One row per filter (`categories`, `search` text and CPF/CNPJ, `accountType`, `accountSubtype`, `minAmountCents`, `maxAmountCents`): exactly two recorded filters, both carrying the parsed value (`search` as `{kind: "text", term: "IFOOD"}` / `{kind: "document", ...}`), the first with `from/to` = periodA, the second with periodB.
- The recorded filters equal what `summarizeTransactions` records for the same filters plus each period's dates (the "same results as two summarize calls" guarantee at the request level).
- Omitted `groupBy` is echoed as `"category"`.

**AT3: "Only spending is compared: transfers, bill payments, income and future instalments never make a group new, gone or changed."** (tool-level)
Fixture over two periods with a purchase category that grows, one that shrinks to zero, a category with only income, own-account transfers and a card bill payment in both, and a future-dated instalment in B:
- The income-only, transfer and bill-payment groups are absent (zero spent in both periods).
- The shrunk group is `gone` with `spentB: "0.00"` and no `changePercent`; the grown group is `changed` with `changePercent` at one decimal, rounding half away from zero (`spentA` 400 → `spentB` 401 gives `"0.3"`; 401 → 399 style decrease gives a negative value).
- The future instalment is in `periodB.upcoming` and not in any `spentB`; `periodA` has no `upcoming` key.
- `Σ spentA = periodA.spent`, `Σ spentB = periodB.spent`, `Σ change = change`.

**AT4: "Merchants are matched across periods before the top 20 is taken, and the rest fold into one Outros that still adds up."** (tool-level)
25 merchants with distinct changes (two with equal `|change|` to pin the tie-break by key), including `SMALL` with a tiny spend in A (it would fall inside A's "Outros" under `summarizeTransactions`'s per-period cap) and the largest spend in B:
- `groupBy: "merchant"` returns 21 groups: 20 by `|change|` desc, ties by key, then `{others: true, label: "Outros", groupCount: 5, spentA, spentB, change}` whose figures are the sums of the five folded merchants.
- `SMALL` is `changed`, not `new`.
- The three invariants hold over all 21 entries. With exactly 20 merchants there is no `Outros`.
- Table rows: `groupBy: "counterparty"` with 25 documents folds the same way; `groupBy: "month"` over a 24-month pair of ranges keeps all 24 groups (no cap outside merchant/counterparty).

**AT5: "Malformed or unanswerable requests are refused with a readable message and no query."** (tool-level, table)
- `periodB.endDate` before `periodB.startDate` → `isError`, message names `periodB.endDate`; missing `periodA`; a non-ISO date; `groupBy: "day"`; a search that normalizes to nothing (`"LTDA"`). No filter recorded in any case.
- Overlapping or reversed periods (B before A) are accepted and computed as given.
- An unavailable connection and a two-currency wallet are refused with the same text `summarizeTransactions` returns (shared guards).

---

## Design patterns

- **Facade over the grouping engine (`groupRows` in `aggregate.ts`).** `aggregate()` becomes `groupRows()` + `capGroups()`. The comparison calls `groupRows()` per period and gets ADR-0002's classification, keys and axis order without re-deriving them, so `compareSpending` and `summarizeTransactions` can never disagree on what one period spent (AC1).
- **Pure core function for the join (`compareSpending` in `src/core/compare-spending.ts`).** A full outer join on `Map<string | null, …>` of two periods' states, status, change, percent tenths, ordering and the paired others bucket. No I/O; table-tested; mutation-tested.
- **Table lookup for labels (existing `LABELS` Strategy table, now shared).** Exporting `KEY_FIELDS` and a `labelOf(groupBy, identity, accounts)` keeps naming in one place, so a merchant reads the same in both tools; widening `LabelOf`'s parameter to `Pick<KeyedGroup, "key" | "name">` lets a comparison group use it without faking money fields.
- **Shared schema fragment.** The input is `transactionFilterFields.omit({startDate, endDate}).extend({periodA, periodB, groupBy})`, and each period's filter is `toTransactionFilter({...rest, ...period}, accounts)`. The same function builds the request for both tools, which is what makes "results match two summarize calls" structural rather than tested-in.
- **Core / handler / format split** following `listRecurringPayments`: `prepare()` for validation and source checks, a thin execute step, a pure `serializeComparison()` in the format file.

---

## Tasks (TDD: red, green, refactor; extend existing test files, table tests where possible)

**Task 1: move `daysBetween` to `src/core/date.ts`.** Move `daysBetween` (exported), `toEpochDay` (private) and `parts` (exported as `calendarParts`, because `addDays`/the month and year advancers in `recurring-cadence.ts:114-136` still need it) to `date.ts`. `recurring-cadence.ts` imports `daysBetween` and `calendarParts`; `recurring-payments.ts` imports `daysBetween` from `date.ts`. Pure move, no copy. Add `tests/core/date.test.ts` rows: same day → 0; `2026-02-01`→`2026-02-28` → 27; across a year end; leap day `2028-02-28`→`2028-03-01` → 2. Existing recurring tests stay green untouched.

**Task 2: split `aggregate.ts` and add the uncapped entry point.** Per small call 8, move types + `capGroups` to `src/core/group-cap.ts` and re-export. Then export from `aggregate.ts`:
- `groupRows(rows, today, groupBy = category): GroupedRows` with `GroupedRows = { states: readonly GroupState[] /* axis-ordered, uncapped */, spentCents, receivedCents, upcoming }`; `aggregate()` becomes `{ ...totals, groups: capGroups(grouped.states, { limit: groupLimit(groupBy), name }) }`.
- `groupLimit(groupBy): number` (today's `limitFor`) and `groupName(groupBy, rows): string | null` (the axis `name` function).
- Keep the `AXES` table lines untouched (#23 edits `AXES.merchant` later).
Tests in `tests/core/aggregate.test.ts`: existing cases unchanged (the refactor proof); new rows: `groupRows` with 25 merchants returns 25 states; its `spentCents` equals `aggregate()`'s; `groupLimit` is 20 for merchant/counterparty and infinite otherwise; `groupName` for counterparty returns the most recent name across the rows given. `aggregate.ts` and `group-cap.ts` end under 250 lines each.

**Task 3: comparison core.** New `src/core/compare-spending.ts` + `tests/core/compare-spending.test.ts`:
```ts
export type ComparePeriod = { readonly startDate: string; readonly endDate: string; readonly rows: readonly DerivedTransaction[] };
export type PeriodSpending = { readonly startDate; readonly endDate; readonly days: number; readonly spentCents: number; readonly spentPerDayCents: number; readonly upcoming: { totalCents: number; count: number } };
export type SpendingChange =
  | { kind: "keyed"; key: string | null; name: string | null; status: "new" | "gone" | "changed"; spentACents; spentBCents; changeCents; changeTenths: number | null }
  | { kind: "others"; groupCount; spentACents; spentBCents; changeCents; changeTenths: number | null };
export type SpendingComparison = { periodA: PeriodSpending; periodB: PeriodSpending; changeCents; changeTenths: number | null; changes: readonly SpendingChange[] };
export function compareSpending(input: { periodA: ComparePeriod; periodB: ComparePeriod; today: string; groupBy: GroupBy }): SpendingComparison;
```
Steps: `groupRows` per period → join by key → drop zero/zero → status → `changeCents`, `changeTenths` (null for `new`/`gone`, and for `Outros`/the total when spentA is 0) → sort `|change|` desc, ties by `key ?? ""` → keep `groupLimit(groupBy)`, fold the rest into a paired others entry → `name` via `groupName(groupBy, [...rowsA, ...rowsB])` for non-null keys. Keep functions small (complexity 6, ceiling 7 is an error, 16 statements, no ternary). Table tests: status matrix (A only, B only, both, both zero omitted, self-transfer-only omitted); upcoming excluded from spent and reported per period; percent table (`400→401` → 3, `400→399` → −3, `8→9` → 125, `3→1` → −667, `100→100` → 0, `0→x` → null) and `spentPerDay` table (100/3 → 33, 200/3 → 67, 50/100 → 1, 0/31 → 0); days inclusive (same day → 1; Oct → 31); tie by key with null first; cap 20 → no others, 21 → others groupCount 1 with summed A/B/change; category axis never folded; overlapping periods count a shared row in both; invariants. Then mutation-test (scoped, see Basic Package) and kill or justify survivors.

**Task 4: shared tool helpers (refactor).**
- Move the guards to `src/mcp/tools/transaction-guards.ts` (small call 9); `transactions.ts` imports them.
- `transactions-format.ts`: export `KEY_FIELDS` and `labelOf(groupBy, group, accounts)`; widen `LabelOf` to `Pick<KeyedGroup, "key" | "name">`.
- `transaction-input.ts`: export `periodInput = z.object({ startDate: dateInput, endDate: dateInput }).superRefine(validateRange)`.
- `src/mcp/format.ts`: `toPercent(tenths)` → `"12.5"`, `"-0.3"`, `"0.0"`; table test in the existing format test file.
The whole existing suite passes with no edits to existing assertions.

**Task 5: the tool.** Write AT2–AT5 red in `tests/mcp/tools/compare-spending.test.ts`, then:
- `src/mcp/tools/compare-spending.ts`: `TOOL = "compareSpending"`, `COMPARE_SPENDING_DESCRIPTION` in the three-part template (one line; "Use this tool when:" bullets for "why did I spend more in X than Y", "did spending on a category or merchant go up" via `categories`/`search`, "which merchants are new or gone"; a "Returns:" paragraph explaining spent-only, new/gone, sorted by absolute change, top 20 + "Outros" for merchants/counterparties, days and spentPerDay for ranges of different length, upcoming per period, `dataThrough` caveat for a current partial month). Schema `compareSpendingInput = transactionFilterFields.omit({startDate: true, endDate: true}).extend({ periodA: periodInput, periodB: periodInput, groupBy: z.enum(GROUP_BY).optional() })`. Handler: `prepare()` (parse, source ok, reader present) → `reader.load(source.connections)` → `unavailableRefusal` → `oneCurrency` → two `reader.query(toTransactionFilter({...filters, ...period}, accounts))` → `compareSpending(...)` → `serializeComparison(...)` → `textResult`. Log `tool`, `rowsA`, `rowsB`, `durationMs`, `outcome`; errors through `finishToolError`, `messageOf` in the catch.
- `src/mcp/tools/compare-spending-format.ts`: `serializeComparison({ comparison, groupBy, currency, accounts, dataThrough })` producing the shape in small call 5 (`toDecimal`, `toPercent`, `KEY_FIELDS`, `labelOf`, `upcoming` only when count > 0).

**Task 6: wiring + e2e.** `src/mcp/server.ts`: one import line and `registerCompareSpending` inserted right after `registerListTransactions` (append-style, away from #29's investments entry). `tests/mcp/server.test.ts`: add `"compareSpending"` after `"listTransactions"` in the ordered list, one `groupBy` enum assertion for it, and AT1 as a new `it(...)` at the end of the describe block.

**Task 7: docs.**
- `docs/adr/0006-compare-spending-between-periods.md` (MADR, `writing-madrs` default template, front matter `status: accepted`, `date: 2026-12-14`, `decision-makers: Marcus Xavier`). Title: "Compare spending between two periods by joining uncapped groups on spent only (refines ADR-0002)". Context: the issue and its AC (with `summarizeTransactions`), and why two capped results are wrong. Decision: spent only via ADR-0002's classify; new/gone by spending, zero/zero omitted; uncapped join, `|change|` ordering, top 20 + Outros on merchant/counterparty only; inclusive days and `spentPerDay` (half up to cents); percent in tenths, half away from zero, omitted for new/gone and when A spent nothing; shared non-date filters. Considered options with their bad consequences: compare spent and received (doubles the payload, no single ranking, transfers show as new groups with zero spend); signed total (counts transfers and bill payments, breaks the AC); cap per period before joining (false new/gone); no cap (hundreds of merchants blow the token budget); scaling group changes to equal days (amounts that exist on no statement, two totals for one question); flat `startDateA…` fields (less readable, duplicated range validation). Consequences: Good (one call answers "why", sums close, same numbers as summarize), Bad (income changes are invisible; an income-only group disappears; a merchant renamed between periods shows as one gone + one new until #23; percent omitted for gone even though −100% is computable), Neutral (overlapping periods allowed). It says it refines ADR-0002 and edits nothing in it. Accepted ADRs (0001–0005) are not touched.
- `docs/adr/README.md`: append one row `| [0006](0006-compare-spending-between-periods.md) | Compare spending between two periods by joining uncapped groups on spent only (refines 0002) | accepted |` at the end of the table.
- `README.md`: one bullet under **Spending**, right after `summarizeTransactions`: "`compareSpending`: what changed between two periods, group by group: spending in each, the difference, which merchants are new or gone, and the days each period covers."
- Run README, the tool description, docblocks and the ADR prose through the `humanizer` skill (CLAUDE.md). `CHANGELOG.md` and `.github/workflows/` stay untouched. No raw personal financial values in fixtures beyond invented round numbers.

**Out of scope:** comparing `received`, scaled per-day group deltas, more than two periods, a `maxGroups` parameter, any storage/SQL change, any change to `aggregate()`'s output or to ADR-0002.

## Risks found during exploration

- **Moving `aggregate.ts` code collides with #23** (wave 3 edits `AXES.merchant`). Keep the `AXES` table lines byte-identical; move only what is below `addToTotals`.
- **Stryker comments must travel with the moved code**, otherwise previously justified survivors reappear in the scoped run on `group-cap.ts`.
- **Shared hotspots with #22/#29/#31:** `server.ts` (one import + one array line), `server.test.ts` (one list entry + one appended `it`), README (one bullet), `docs/adr/README.md` (one appended row). ADR number 0006 is pre-assigned to #27, so no renumbering. Never edit a sibling's lines.
- **`exactOptionalPropertyTypes`:** spreading `{...filters, ...period}` into `toTransactionFilter` must not pass `undefined` keys; `toTransactionFilter` already guards each optional with `!== undefined`, so the spread is safe. Check `tsc` before assuming.
- **Line budgets:** `transactions-format.ts` (98) and `transaction-input.ts` (86) grow slightly; `compare-spending.ts` core should land near 150. If the handler nears 250, the guards file already absorbed the shared code.
- **e2e fixture realism:** fake bank rows must set `descriptionNorm` with `normalizeDescription(description)` (as #26's AT1 does), or merchant keys describe a cache that never exists.

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for
> static analysis, commits, push, PR and ticket move. Run every step in order without asking.
>

Reviewer model: default · Base branch: `main` (compare against `origin/main`) · Branch: `feat/27-compare-spending` · Ticket: GitHub issue `#27` (no project board step)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted
files this plan created or modified. Nothing else.

User rule: tests **and** linter run before every commit, in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

### Basic Package
1. **Tests:** first the related files: `node --test tests/core/date.test.ts tests/core/aggregate.test.ts tests/core/compare-spending.test.ts tests/core/recurring-payments.test.ts tests/mcp/format.test.ts tests/mcp/tools/compare-spending.test.ts tests/mcp/tools/transactions.test.ts tests/mcp/tools/recurring-payments.test.ts tests/mcp/server.test.ts`. Then the full suite as CI runs it: `npm test`, checking that it reports a non-zero `tests` count. All pass, count above the 1072 baseline.
2. **Lint / format:** `npm run lint` (CI's `eslint src tests`; the user rule requires the full CI sequence before every commit). Errors fail (`local/complexity-ceiling` 7 included). Warnings in changed files are sensors: fix them (max-lines 250 → split, complexity 6, max-params 4, 50 lines per function, 16 statements, no ternary) unless the fix leaves this plan's scope; then report it.
3. **Static analysis:** `npm run typecheck`, then `npm run deps` (dependency-cruiser over the whole graph: no cycles, core imports nothing from storage/mcp/pluggy, no orphans). Fix every error in the changed files.
   - Mutation, scoped to new/changed mutable files only (not a CI gate, run once after Task 3 and again if core changes in step 6): `node tools/stryker-preflight.js && npx stryker run --mutate "src/core/compare-spending.ts,src/core/aggregate.ts,src/core/group-cap.ts,src/core/date.ts,src/core/recurring-cadence.ts,src/mcp/format.ts" && npm run mutation:report`. Kill survivors with an assertion or suppress with a reason.
   - N/A: `npm run build` and the `floor` job (build steps, excluded from the package); `npm run coverage` (a report, not a gate).

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and
confirm the problem is real, comes from this branch, and that the fix respects the project's
rules. Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding
you did not verify, and never reject one unread.

4. **Implementation review:** stage the changed files by name (never `git add -A` / `.`), including `docs/plans/2026-12-14-compare-spending-plan.md`. Before staging, grep the changed docs for local paths and harness notes and rewrite any hit generically; also grep the diff for the pre-0.4.0 name of `summarizeTransactions` (`get` + `Transactions` as one word; must be zero hits). Run `flagrare:implementation-review`. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit the feature** (Conventional Commits, as in `git log`), full CI sequence green before each commit:
   - `docs: plan compareSpending` (only `docs/plans/2026-12-14-compare-spending-plan.md`)
   - `feat: compare spending between two periods (compareSpending)`, body: `Closes #27`, plus the evidence for the uncapped join (a merchant inside one period's "Outros" would otherwise show as new).
5. **Bug review:** load `skill_view(name="plan-finish-line", file_path="reviewer-brief.md")` and run its brief against `git diff origin/main...HEAD`, split into file groups per the brief's size table (core / mcp / tests / docs). Do not consult this plan or the issue while reviewing, as the brief requires.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** push to the fork: `git push -u fork HEAD`. Then `flagrare:open-pr`, as a cross-repo PR like wave 1 (#32–#34): write the body to a temporary file (Summary / Code / Testing, humanized, containing `Closes #27`, no sandbox paths), then `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:feat/27-compare-spending --title "feat: compare spending between two periods (compareSpending)" --body-file <body file>`. If the push is refused, stop after the local commits and report the exact commands.
9. **Ticket:** no board step (Marcus moves the card). Confirm the PR body contains `Closes #27` and record it in the report.
