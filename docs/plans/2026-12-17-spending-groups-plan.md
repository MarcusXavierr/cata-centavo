# Spending groups: saved matches with an optional monthly limit, a status check for all of them, and server instructions. Implementation plan (#45)

**Goal:** let an agent save "which transactions count" under a name (delivery, the car, Uber and 99), with a purpose and an optional monthly limit, in `data.db`. Five tools: `saveSpendingGroup`, `updateSpendingGroup`, `deleteSpendingGroup`, `listSpendingGroups`, `getSpendingGroupsStatus`. `summarizeTransactions`, `listTransactions` and `compareSpending` accept `group: "<name>"`. The MCP server sends `instructions` at initialize. The status reports facts: what was spent, the largest row, the limit and its status, what was spent by this day in earlier months, the average when there is no limit, and a projection built from scheduled items plus the group's usual variable rest of the month. It never uses a linear pace.

**Inputs:** issue #45 (= `docs/backlog/13-spending-groups.md`), the intake brief, Marcus's final decisions (table below). Branch `feat/45-spending-groups`, base `origin/main` @ `0d8cc5c` (#39, #50, #48 and #43/PR #56 merged; max-lines 500). The branch has been fast-forwarded to `0d8cc5c`, so the bill-payment pre-pass (`src/core/bill-payment.ts`, `withBillPayments` in `spending-period.ts`, ADR-0018) is already in the base. Plan against it directly.

**Runtime:** Node 26, the default `node`. Never `nvm use`. A test run that prints `tests 0` executed nothing and counts as a failure. No live Pluggy call is needed. If you run an optional live sanity check with the env creds, print only anonymised counts and percentages. Every test uses synthetic data.

**Naming:** the totals tool is `summarizeTransactions`. The old name (`get` + `Transactions` as one word) must not appear anywhere this branch touches.

**Not planned:** mutation testing (Stryker) in any phase. `CHANGELOG.md` (written at release). Anything under `.github/workflows/`.

---

## Decisions in force (Marcus, final)

| # | Decision |
|---|---|
| Shape | **One PR, seven commits**, each green on the full CI sequence on its own: (1) storage, catalog tools, overlap check, before/after totals on update; (2) `group` filter on list/summarize/compare; (3) status without the projection; (4) the recurring detector keeps every occurrence id, and the response stays capped at 24; (5) projection; (6) server instructions; (7) ADR and docs. |
| 45-Q1 = A | A connection's **data through** is the day before its last sync (`lastUpdatedAt`, as a São Paulo day), capped at today. It is **not** the newest row date. A quiet account must not inflate the projection. |
| 45-Q2 = A | When `group` is passed to `summarizeTransactions` or `compareSpending`, the `cardsBy` default becomes `"date"`. An explicit `cardsBy` still wins. The descriptions say so. (`listTransactions` has no `cardsBy`.) |
| 45-Q3 = A | No version field. Every read revalidates each saved `match` against today's rules. A broken group (unknown account, a regex the policy now refuses, …) appears with `problem` and no numbers, and the other groups come out normally. Each group is evaluated in isolation: one failing match or connection must not refuse the whole call. A future grammar change ships with a DATA migration that rewrites the stored JSON. Recorded in ADR-0019. |
| 45-Q4 = A | The status shows `saved` (`deposited`/`withdrawn`/`net`, omitted when zero) the way `summarizeTransactions` does. The limit, the status and the projection look only at spending. |
| 45-Q5 = A (**changes the issue's AC6**) | A stale connection **never** makes the projection unavailable. The projection is always computed from the fresh connections. When a stale connection had rows of the group in the months used (6 full + current), the projection carries `incomplete: true` plus the stale connection(s) and the reason. Stale connections outside that window are only listed under `staleConnections`. "Fewer than 3 fully covered months" still makes the projection unavailable, and coverage is judged only over the fresh connections. Recorded in ADR-0019 with the rejected options: "unavailable on stale" (the issue's original rule) and "a plain list without marking". |
| 45-Q6 = A | The next instalment is expected on the same day of the month as the last posted instalment, one month later. It is computed from the cache with no bank call, and gets `late: true` once that date is on or before the cut-off. |
| Other ACs | AC1 (group total = `summarizeTransactions` with the match and `cardsBy: "date"`, survives a cache rebuild), AC2 (duplicate overlap refused without `force`), AC3 (approaching/over from actual spending only, no linear pace), AC4 (an instalment is counted once), AC5 (a late recurring charge is in `committed`) and AC7 (instructions ≤ ~250 words) stand as written. |
| #43 | Status totals go through `readSpendingPeriod`, so they inherit #43's bill-payment exclusion and #50's `saved`. One AT has a paired bill payment, and that AT is part of this PR. |
| ADR | Pre-assigned **0019**. 0018 is #43's (merged) and 0021 is #23's. One record, see Own calls. Never another number. |
| Merge order | #43 (done) → #23 → #45. #23 adds CACHE `{to: 7}`. This PR adds **DATA `{to: 4}`** and no CACHE migration. |

### AC6 as rewritten (this is the one the tests implement)

> With a connection three days behind, the rest of the month is measured from the day after its data-through day (the day before its last sync). A stale connection never makes the projection unavailable. The projection is computed from the fresh connections, and when a stale connection had rows of the group in the 6 full months plus the current one, it carries `incomplete: true` with that connection and the reason. A stale connection whose group rows are all older appears only in `staleConnections`. Fewer than three fully covered months, judged over the fresh connections, makes the projection unavailable with that reason, and `committed` is still returned.

---

## What exploration established (grounding)

- **Storage pattern.** `src/storage/closing-days.ts` (34 lines): prepared statements over `userdata.card_closing_day`, an injected `Clock`, and an upsert. Contract `ClosingDayStore` is in `src/core/contracts.ts:217-223`. `DATA_MIGRATIONS` (`src/storage/migrations.ts:163-212`) ends at `to: 3`, so the next one is **`to: 4`**. Wiring: `src/bin/main.ts:17,98,129,255-257` → `toSource(…, { reader, writer, closingDays })` → `Source.closingDays?` (`src/mcp/source.ts:13`) → `ToolDeps.closingDays` (`src/mcp/tools/result.ts:13`) → `toolDeps()` (`src/mcp/server.ts:67-80`).
- **In-memory trap.** `openDatabase` with `:memory:` + `CACHE_MIGRATIONS` attaches an in-memory `userdata` and replays `DATA_MIGRATIONS` with `CREATE TABLE ` rewritten to `CREATE TABLE userdata.` (`src/storage/db.ts:77-82`). A separate `CREATE UNIQUE INDEX` would land on `main` and fail, so **uniqueness must be an inline column constraint** (`name_key TEXT NOT NULL UNIQUE`). `tests/storage/migrations.test.ts:80-87` pins the DATA table list (five tables today, six after this PR).
- **Tool pattern.** `src/mcp/tools/closing-days.ts`: `Use this tool when / Returns` descriptions, zod schema, `resolveStore`, `textResult`. Registration goes through `REGISTRARS` in `src/mcp/server.ts:44-66`. `createServer` calls `new McpServer({ name, version })` with no options. SDK 1.29.0 `ServerOptions.instructions?: string`, and the client exposes `getInstructions()`.
- **Totals read.** `readSpendingPeriod` (`src/mcp/tools/spending-period.ts`) with `cycles: null` means `cardsBy: "date"`. Since #43 each read is stamped by `withBillPayments` (candidates read over every checking account and card, ignoring filters), and `classify` (`src/core/aggregate.ts`, private, `RULES`) excludes a stamped side unless the row was corrected. `aggregate(rows, today).spentCents` does **not** net refunds: a positive row is `received` (the preview test's August is 45.00 with a 10.00 refund). `saved` comes from `Aggregate.saved`.
- **Month helpers.** `previewMonths(today)` (6 full + current), `addMonths`, `dayInMonth` (clamps), `daysInMonth`, `addDays` in `src/core/calendar.ts`, `todayIn`/`localDayOf`/`daysBetween` in `src/core/date.ts`. The preview reads month by month (`preview-spending-group.ts:120-133`).
- **Match.** `normalizeMatch` is idempotent and canonical (`src/core/transaction-match.ts:78`). `matchInput` (zod, strict, re-runs every core validator including `regexProblem`) is in `src/mcp/tools/match-input.ts`. `matchAccountRefusal(match, accounts)` and `spendingGuards` (refuses the whole call on an unavailable connection, mixed currency, or an unknown `accountId`) are in `src/mcp/tools/transaction-guards.ts`. A regex the SQL function refuses **throws in the query** (ADR-0015).
- **Freshness.** `Account.lastUpdatedAt` is the connection's (`src/core/account.ts:29-30`). `staleness(lastUpdatedAt, now)` (`src/core/staleness.ts`) gives `{ stale, reason }`, stale at ≥ 7 days or never synced. `reader.dataThrough` = `MAX(local_date) ≤ today` per connection (`src/storage/transactions.ts:219`). That is the newest row, which Q1 rejects for the cut-off. No "coverage start" exists per connection.
- **Recurrences.** `detectRecurringPayments({ rows, dataThrough })` (`src/core/recurring-payments.ts:55`) caps `transactionIds` at `MAX_TRANSACTION_IDS = 24` inside `present()`. Its only consumers are `recurring-payments.ts` (tool) and `recurring-payments-format.ts`. `nextExpectedDate`, `latestAmountCents`, `lastDate`, `status`, `accountIds` already exist. Tests pin the cap at `tests/core/recurring-payments.test.ts:237-239`. The tool reads `reader.query({ accountIds, from: "0001-01-01", to: today })`.
- **Instalments.** `debitRows` (`src/core/instalment-grouping.ts:29`, exported) is the "carries an instalment counter" rule (number and total present, total ≥ 2, debit). `identifyPlans(rows)` (`src/core/instalment-identity.ts:30`) groups a card's rows into purchases (`PlanGroup` = `PlanRow[]`, oldest first). `deriveInstalmentPlans` projects by **bill cycle** and needs `getBills` (network), so it is not used (Q6).
- **Test fakes.** `fakeSource` (`tests/fakes/fake-source.ts`) runs the real reader over an in-memory cache with `userdata` attached, and `cardSpendingDeps` (`tests/fakes/card-spending.ts`) builds `ToolDeps` with a `fixedClock`. `account()`/`connection()` default `lastUpdatedAt` to **2026-07-25**, which is stale for any December test, so every status test sets it. `createServer` uses the real clock, so e2e tests use dates relative to `todayIn(now)` (pattern: `tests/mcp/match.test.ts:204`).

---

## Design

### Data and contract (commit 1)

**DATA migration `to: 4`** (`src/storage/migrations.ts`, appended after `to: 3`):

```sql
CREATE TABLE spending_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL,
  match_json TEXT NOT NULL,
  monthly_limit_cents INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

The docblock above `DATA_MIGRATIONS` gains: "`match_json` is the normalized match (ADR-0015). A grammar change that would refuse a stored match ships with a DATA migration that rewrites it (ADR-0019)."

**`src/core/contracts.ts`** (appended after `ClosingDayStore`, nothing else touched):

```ts
/** A saved spending group as `data.db` holds it; `matchJson` is revalidated on every read (ADR-0019). */
export type StoredSpendingGroup = {
  readonly id: string; readonly name: string; readonly purpose: string;
  readonly matchJson: string; readonly monthlyLimitCents: number | null;
  readonly createdAt: string; readonly updatedAt: string;
};
export type SpendingGroupFields = Pick<StoredSpendingGroup, "name" | "purpose" | "matchJson" | "monthlyLimitCents"> & { readonly nameKey: string };
export type SpendingGroupStore = {
  list(): readonly StoredSpendingGroup[];            // by name_key
  byId(id: string): StoredSpendingGroup | null;
  byNameKey(nameKey: string): StoredSpendingGroup | null;
  insert(fields: SpendingGroupFields): StoredSpendingGroup;
  update(id: string, fields: SpendingGroupFields): StoredSpendingGroup | null;
  delete(id: string): number;
};
```

**`src/storage/spending-groups.ts`**: `createSpendingGroupStore(db, clock = systemClock, newId = randomGroupId)`, modelled on `closing-days.ts`. `randomGroupId()` = `` `grp_${randomUUID().replaceAll("-", "").slice(0, 12)}` ``, injectable for tests. `update` writes every field (the tool merges first). No unique-violation handling: the tool checks `byNameKey` first, and the `UNIQUE` constraint is the backstop.

**Wiring:** `Source.spendingGroups?: SpendingGroupStore` (`source.ts`), `ToolDeps.spendingGroups?: SpendingGroupStore | null` (`result.ts`), `toolDeps()` passes `options.source.spendingGroups ?? null` (and `null` in the broken-config branch), `main.ts` builds `createSpendingGroupStore(databases.db, systemClock)` next to `closingDays` and passes it through `toSource`. `fakeSource` gains `spendingGroups: createSpendingGroupStore(db)` over its in-memory db (keep a reference to the db it opens), so every e2e test has a real store.

### Core (pure)

**`src/core/spending-groups.ts`** (commits 1, 3):
- `spendingGroupNameKey(name)`: NFD, strip combining marks, lowercase, collapse whitespace, trim. Same fold as `description.ts:66`, written once here.
- `percentTenths(part, whole)`: tenths of a percent, rounded half away from zero, the same rounding `compareSpending` uses. `null` when `whole` is 0.
- `limitStatus(spentCents, limitCents)`: `{ usedTenths, remainingCents, status }`, where `status` is `"over"` when `spent > limit`, `"approaching"` when `spent ≥ 80% of limit` (integer test: `spent * 10 >= limit * 8`), else `"ok"`. Reaching the limit exactly is `approaching`, not `over`. `remainingCents` may be negative. Status values go in a `const` object plus a derived union.
- `bySeverity`: the comparator. Over > approaching > ok > no limit. Ties go by `usedTenths` desc; groups with no limit go by spent desc; then `nameKey`. Groups with a `problem` come last, by name.
- `overlapWith(newIds, existing: { id, name, ids }[], spentById)`: the existing group sharing the most of `newIds` when that share is **> 50%** of `newIds.length`, as `{ id, name, sharedRows, newRows, sharedSpentCents }`; else `null`. With no new rows the result is `null`.
- `largestRow(rows, today)`: the spent row with the largest magnitude, with `sharePercent` of the month's spent. A row counts as spent when `aggregate([row], today).spentCents > 0`, which goes through the public `aggregate` so `classify` stays the only place that decides (and `aggregate.ts` is not edited). Absent when nothing was spent.
- `byThisDay(months, dayNumber)`: for each history month's rows, `spent` up to `dayInMonth(month, day)` and `monthTotal`, both via `aggregate(...).spentCents`. All matched rows count, scheduled included, as the issue says.
- `vsAverage(spentCents, previousTotals)`: only for groups without a limit. Average of the covered months among the 3 previous full months (`previousMonths` = how many were usable), integer cents rounded half up, `changeTenths` via `percentTenths`. Absent when none is usable.

**`src/core/group-coverage.ts`** (commit 3, used again by 5): connection freshness and coverage, from plain inputs.
- `connectionFreshness(accounts, now, today)`: per connection, `{ connectionId, lastUpdatedAt, stale, reason, through }`, where `through` = `min(today, addDays(localDayOf(lastUpdatedAt), -1))` (Q1). A connection that never synced is stale with no `through`. The result is a `Map` keyed by connection id.
- `dataFrom(rows)`: `MIN(localDate)` per connection, computed from the whole-cache rows the status reads anyway (for recurrence detection). **No new store or reader method**, so `TransactionStore`/`storage/transactions.ts` stay untouched (they are #23's hotspot).
- `coveredMonths(months, connections, freshness, dataFrom)`: the months whose first day is on or after every **fresh** group connection's `dataFrom` and whose last day is on or before its `through`. With no fresh group connection, every month counts as covered (nothing could be missing).
- `cutoffOf(asOf, freshGroupConnections)`: `min(asOf, oldest through)`. `asOf` when there are none.

**`src/core/spending-projection.ts`** (commit 5):
- `scheduledIds(rows, recurrences)`: ids of rows that carry an instalment counter (`debitRows`) or are occurrences (`transactionIds`, now uncapped) of an **active debit** recurrence. Every other matched row is variable.
- `variableRest(monthRows, cutoffDay, scheduled, today)`: the variable rows after `dayInMonth(month, cutoffDay)` through the month's end, `aggregate(...).spentCents`. `cutoffDay` 0 means the whole month. A day the month lacks clamps to its last day, so the rest is 0.
- `median(values)`: odd → the middle value. Even → the mean of the two middle values, rounded half up to the cent. Also `min` and `max`.
- `nextInstalment(plan)` (Q6): the plan's latest posted row (`localDate ≤ today`). If `number < total`, the next one is expected on `dayInMonth(addMonths(month, 1), day of that row)` for `amountCents` of that row, described as `` `${descriptionNorm} ${pad2(number+1)}/${pad2(total)}` ``. `null` when the plan is complete.
- `scheduledUpcoming({ plans, recurrences, groupIds, month, cutoff, monthRows })`:
  - *Instalment item:* a plan belongs to the group when its **latest** row id is in `groupIds`. When the plan already has a row dated in the status month, it is that row: posted rows are in `spent`, and a future-dated one becomes an item at its own date and amount. Otherwise the item is `nextInstalment` when it falls in the status month.
  - *Recurring item:* an active debit recurrence whose latest occurrence is in `groupIds`, whose `nextExpectedDate` is in the status month, and with no occurrence dated in the status month (`lastDate < month start`). The amount is `latestAmountCents`.
  - `late: true` when `expectedOn ≤ cutoff`. Items are sorted by `expectedOn`, then description.
- `projectMonth({ spentCents, scheduled, history, cutoff, incomplete })`: `committed = spent + Σ scheduled` is always returned. With fewer than 3 covered history months the result is `{ available: false, reason: "only N fully covered months before <month> (needs 3)", scheduledUpcoming, committed }`. Otherwise it is `{ available: true, cutoff, monthsUsed, scheduledUpcoming, committed, usualVariableRest: { median, min, max }, expected, min, max }`, and when stale connections had group rows in the window it adds `incomplete: true, staleConnections: [...]` (Q5).

Money stays integer cents in core. `toDecimal`/`toPercent` happen only in the formatter.

### MCP layer

**`src/mcp/tools/spending-group-reads.ts`** (commits 1–3, shared by every group tool and the filter):
- `savedMatch(stored, accounts | null)`: `JSON.parse(matchJson)` → `matchInput.safeParse` (today's grammar and regex policy) → when `accounts` is given, `matchAccountRefusal`. Returns `{ ok: true, match: TransactionMatch }` (normalized) or `{ ok: false, problem }`, with the problem in the same words the tools use (`"match.any.0.regex …"`, `"… is not one of the connected accounts"`).
- `monthTotals({ reader, accounts, match, months, today })`: `readSpendingPeriod({ input: { startDate, endDate, match }, cycles: null, … })` per month. It returns each month's counted rows plus `aggregate`, so the status, the overlap check and the before/after all read exactly what `summarizeTransactions` with `cardsBy: "date"` reads (AC1, bill payments, `saved`).
- `resolveGroupFilter(deps, input)` (commit 2): `group` + `match` → refusal "Pass either `group` or `match`, not both." An unknown name → "No spending group named X. Saved groups: A, B." (or "none are saved"). A broken group → "Spending group X cannot be used: <problem>. Fix it with updateSpendingGroup." Otherwise it returns the input with `match` set to the saved match and, for tools with `cardsBy`, `cardsBy: input.cardsBy ?? "date"` (Q2). It runs before `reader.load`'s guards, so `spendingGuards` checks the group's `accountId`s like any match. The cursor fingerprint in `listTransactions` sees the resolved `match`, so a cursor stays tied to the group's rules.

**`src/mcp/tools/spending-groups.ts`** (commit 1): the four catalog tools, using `resolveStore` like closing days.
- `saveSpendingGroup { name (1–60), purpose (1–300), match: matchInput, monthlyLimitCents?: positive int, force?: boolean }`: load → `spendingGuards` → name key taken → refusal naming the existing group and its id. Then the overlap check: the window is `previewMonths(today)` read as one `readSpendingPeriod` range (date mode), new match vs. each **valid** stored group (broken ones are skipped). On overlap without `force` → `{ created: false, overlapsWith: { id, name, sharedRows, newRows, sharedSpent } }`, a normal result (not `isError`) because the agent is expected to act on it. Otherwise insert → `{ created: true, group }`.
- `updateSpendingGroup { id, name?, purpose?, match?, monthlyLimitCents?: int > 0 | null, force? }`: unknown id → error. `null` removes the limit. A rename that collides → refusal. When the normalized match differs (JSON inequality), it adds `matchChange: { months: [{ month, before, after, partial? }] }` over the preview's 7 months by purchase date. `before` is omitted when the old match no longer validates (then `previousProblem` says why). No overlap re-check on update (brief).
- `deleteSpendingGroup { id }` → `{ id, deleted }`.
- `listSpendingGroups {}` → `{ groups: [{ id, name, purpose, match, monthlyLimit?, problem?, createdAt, updatedAt }] }`, sorted by name. No `reader.load` (the issue says no computation, cheap), so here `problem` covers grammar and regex-policy failures only. An unknown `accountId` needs the loaded accounts and is reported by the status and by the `group` filter (see Own calls).
- Group output shape (shared formatter): `monthlyLimit` via `toDecimal`, `match` as the stored normalized object.

**`src/mcp/tools/spending-groups-status.ts` + `spending-groups-status-format.ts`** (commits 3, 5): `getSpendingGroupsStatus { month?: "YYYY-MM" (not after the current month), groups?: string[] (names) }`.
1. Parse → `resolveStore` → reader present → `reader.load(connections)`. **No `spendingGuards`:** mixed currency still refuses the call (`oneCurrency`/`currencyError`). An unavailable connection does not refuse: the payload gets top-level `unavailable` and a `notice`, and its accounts are not in `loaded.accounts`. Unknown names in `groups` → error listing the saved names.
2. Shared context, read once: `today`, `asOf` (= today for the current month, the month's last day for a past one), `freshness`, the whole-cache rows `reader.query({ accountIds, from: "0001-01-01", to: monthEnd })`, `dataFrom`. From commit 5 also: `detectRecurringPayments({ rows ≤ today, dataThrough: reader.dataThrough(...) })` (same inputs as `listRecurringPayments`) and `identifyPlans` per card account over that card's rows.
3. Per group, inside its own `try/catch` (Q3 isolation). `savedMatch(stored, loaded.accounts)` → `problem` on failure. A thrown query (a regex the SQL function refuses) is caught → `problem: "Cannot evaluate: <message>"`. Otherwise:
   - `groupRows` = `reader.query({ accountIds, from: "0001-01-01", to: monthEnd, match })`: membership ids, the group's connections in the window, stale connections with any group row. This is a membership read only. **Every total goes through `monthTotals`.**
   - Status month via `monthTotals`: `spent`, `rows` (count of rows in the month), `largest`, `saved`, `limit` (`amount`, `usedPercent`, `remaining`, `status`).
   - The 6 previous full months via `monthTotals` (read once each; the same reads feed `byThisDay`, `vsAverage` and, in commit 5, the variable rest). `byThisDay` lists covered months, newest first, day = `asOf`'s day.
   - `dataThrough: [{ connectionId, through }]` for the group's window connections (Q1 value). `staleConnections: [{ connectionId, lastUpdatedAt, reason }]` for stale connections holding any row of the group.
   - Commit 5: `projection` from `projectMonth`. History variable rest uses only rows of fresh connections. `committed` uses the full `spent`. `incomplete` when a stale connection has group rows in the window.
4. Sort with `bySeverity`, format, then `textResult` (prune drops absent keys; an absent `limit`/`vsAverage`/`largest`/`saved` is a missing key, never `null`).

Response top level: `{ month, asOf, daysElapsed, daysInMonth, groups: [...], unavailable?, notice? }`. A group with a problem is `{ id, name, purpose, problem }`.

**Group filter (commit 2)** in `transaction-input.ts`: `transactionFilterFields` gains `group: z.string().min(1).optional()`. A shared `validateGroupOrMatch` refinement is added to the `superRefine` chains of summarize/list and to a new one on compare. The handlers of `transactions.ts`, `list-transactions.ts` and `compare-spending.ts` call `resolveGroupFilter` right after parsing. `toTransactionFilter` never sees `group`.

**Descriptions** (append, never rewrite existing sentences, which keeps #23's rebase trivial; humanize):
- `summarizeTransactions` / `compareSpending`, at the end of `Returns:`: "`group` takes the name of a saved spending group and uses its saved `match`, so it cannot be combined with `match`. With `group`, card purchases count by purchase date unless you pass `cardsBy`, so the total equals what `getSpendingGroupsStatus` reports for the group."
- `listTransactions`: "`group` takes the name of a saved spending group and lists the rows its saved `match` catches. It cannot be combined with `match`."
- `getSpendingGroupsStatus`: "groups count card purchases by purchase date, never by bill; `getBillSummary` is for bills", "only spending counts toward the limit and the projection; money set aside is shown as `saved`", "`status` comes from what was spent, never from a pace", "a group with `problem` needs `updateSpendingGroup`", the projection fields, `incomplete`, `late`, and that the agent decides whether to notify.

**Server instructions (commit 6):** `src/mcp/instructions.ts` exports `SERVER_INSTRUCTIONS`, and `createServer` passes `new McpServer(info, { instructions: SERVER_INSTRUCTIONS })`. Draft (~190 words, humanize before committing):

> cata-centavo answers questions about the user's own Brazilian bank accounts and credit cards, read through Open Finance: balances, transactions, spending totals, card bills, instalments, recurring payments, investments and loans.
>
> Amounts are in reais, as decimal strings. Transfers between the user's own accounts and credit card bill payments are not spending, and money put into investments or savings pots is reported as `saved`, never as spending or income. Bank data can trail by days: read `dataThrough`, check `listSources` when in doubt, and say so when a bank is behind or stale.
>
> A spending group is a saved `match` with a name, a purpose and an optional monthly limit, such as delivery or the car. Call `listSpendingGroups` before creating one, test the match with `previewSpendingGroup`, then `saveSpendingGroup`. For limits and periodic checks, call `getSpendingGroupsStatus` once: it reports what was spent, what is scheduled and a projection from the group's own history. Never project a linear pace yourself. Pass `group` to `summarizeTransactions`, `listTransactions` or `compareSpending` to read a group's rows; groups count card purchases by purchase date.

### Recurring detector refactor (commit 4)

`RecurringPayment.transactionIds` keeps **every** occurrence, newest first (docblock: "Newest first, every occurrence; the tool response caps it at `MAX_TRANSACTION_IDS`"). `present()` drops `.slice(0, MAX_TRANSACTION_IDS)`. `recurring-payments-format.ts` `serializePayment` slices it (`payment.transactionIds.slice(0, MAX_TRANSACTION_IDS)`). The wire does not change. The core test at `recurring-payments.test.ts:237-239` changes to "keeps all 29 ids", and a new tool-level test asserts the response still carries 24 (`tests/mcp/tools/recurring-payments.test.ts`).

### Design patterns

- **Repository** (`SpendingGroupStore` in `contracts.ts`, SQLite in `storage/`): the tools and core never see SQL, and tests swap in the in-memory store. It is the same seam closing days use.
- **Facade over the one totals read** (`monthTotals` → `readSpendingPeriod`): status, overlap, before/after and the `group` filter cannot drift from `summarizeTransactions` (AC1). #43's bill-payment stamp and #50's `saved` come for free.
- **Specification revalidated on read** (`savedMatch`): the stored JSON is data, and today's `matchInput` + `matchAccountRefusal` decide whether it is still a valid specification. That is what lets a group fail alone (Q3) with no version field.
- **Bulkhead** (per-group `try/catch` in the status): a regex the SQL function now refuses throws inside one group's evaluation and becomes that group's `problem`.
- **Pure core + thin orchestrator** (`group-coverage.ts`, `spending-projection.ts` decide; `spending-groups-status.ts` only reads): every projection rule is table-testable without SQLite.

---

## Acceptance tests (write first, red → green)

Behavior-first, against public surfaces: MCP calls over `InMemoryTransport`, `handle*` tool functions with real `ToolDeps`, the store's methods, and the core's exports. Fakes only at the bank (`fakeBank`) and the clock (`fixedClock`). Absent keys are asserted with `!("key" in obj)`, never `null`. Every status fixture sets `lastUpdatedAt` on its accounts and connections (the fake's default, 2026-07-25, is stale in December).

**AT1 (e2e, assembled server): "An agent saves a delivery group, finds it in the list, reads the same month through `summarizeTransactions` with `group` and with the match plus `cardsBy: "date"`, sees that total in `getSpendingGroupsStatus`, and the server's instructions arrive at initialize under 250 words."** `tests/mcp/spending-groups.test.ts`, `createServer({ source: fakeSource(...) })`, dates relative to `todayIn(now)` (pattern `match.test.ts:204`), accounts with `lastUpdatedAt: new Date()`. Fixture: card iFood row on day 1 of the current month (−45.00), a card iFood Mercado row (−80.00, excluded by the match), a PIX iFood row on day 1 (−20.00).
- *Commit 1:* `listTools` contains the four catalog tools (appended to the `server.test.ts` list). `saveSpendingGroup({ name: "Delivery", purpose, match: DELIVERY, monthlyLimitCents: 30000 })` → `created: true`, an id starting with `grp_`. `listSpendingGroups` shows it with `monthlyLimit: "300.00"` and the normalized match. A second save named `"délivery "` is refused, naming the existing group.
- *Commit 2:* `summarizeTransactions({ startDate: month-01, endDate: month-last, group: "Delivery" })` `spent` === the same call with `match: DELIVERY, cardsBy: "date"` === `"65.00"`.
- *Commit 3:* `getSpendingGroupsStatus({})` → the group's `spent: "65.00"`, `rows: 2`, `limit.status: "ok"`, `limit.usedPercent: "21.7"`.
- *Commit 6:* (in `tests/mcp/server.test.ts`) after `client.connect`, `client.getInstructions()` is a string, mentions `getSpendingGroupsStatus` and `saved`, and has ≤ 250 words (`split(/\s+/u)`). It also works with a broken configuration.

**AT2 (integration, storage on real files): "A saved group survives a cache rebuild, keeps its id across a rename, and the data file migrates from 3 to 4 without touching the user's earlier data."** `tests/storage/spending-groups.test.ts` (pattern `tests/storage/categories.test.ts:106`, `openDatabases` under `tmpdir()`):
- insert → `byNameKey(spendingGroupNameKey("Délivery"))` finds it; `update` with a new name keeps the id and moves `updated_at` (fixed clock); `delete` returns 1, then 0.
- With a group saved, `PRAGMA main.user_version = 0`, reopen with `openDatabases`, and `list()` returns the identical group. That is the storage half of AC1. The status half: `tests/mcp/tools/spending-groups-status.test.ts` asserts the status `spent` equals `handleSummarizeTransactions` with the match and `cardsBy: "date"` for the current and a past month.
- A second insert with the same `name_key` throws (the `UNIQUE` backstop).
- `tests/storage/migrations.test.ts`: the DATA table list gains `spending_groups`; a data file stamped at 3 with a closing day migrates to 4 and keeps it. A fresh `:memory:` cache (attached `userdata`) has the table (proves the inline `UNIQUE` survives the `CREATE TABLE userdata.` rewrite).

**AT3 (integration, catalog and filter tools): "Saving a group that mostly repeats another returns that group and the overlap and creates nothing without `force`; updating a match returns the months before and after; a broken saved group is reported with `problem` while the others still work; `group` resolves to the saved match and defaults cards to purchase date."** `tests/mcp/tools/spending-groups.test.ts` and `tests/mcp/tools/spending-group-filter.test.ts`, `cardSpendingDeps`-style deps plus `spendingGroups` over the same db, fixed clock 2026-12-15.
- *Commit 1:* "Delivery" saved (`any: [{ category: "11020000" }]`). Saving "iFood" (`regex: "ifood"`, 3 of its 4 rows in Delivery) → `{ created: false, overlapsWith: { id, name: "Delivery", sharedRows: 3, newRows: 4, sharedSpent } }`, and `listSpendingGroups` still holds one group. With `force: true` → created. Exactly 50% shared → created without `force`. `updateSpendingGroup` with a new match → `matchChange.months` holds 7 entries (the last one `partial`), and `before`/`after` per month equal two `summarizeTransactions` calls by date. An update with only `purpose` has no `matchChange`. `monthlyLimitCents: null` removes the limit (the key is absent afterwards). An unknown id is an error.
- *Commit 1 (Q3):* a row inserted directly into `userdata.spending_groups` with a regex `regexProblem` refuses (`"(a+)+"`) → `listSpendingGroups` shows it with `problem` naming `match.any.0.regex`.
- *Commit 2:* `group` + `match` → refusal. An unknown group → error listing the saved names. Q2: with `group` and no `cardsBy`, a card purchase of 3 Dec on November's bill counts in **December** (by date); with `group` and `cardsBy: "bill"` it counts in November. `compareSpending` with `group` equals two date-mode summaries. `listTransactions` with `group` lists exactly the match's rows, and its cursor is refused under another group (fingerprint).
- *Commit 3 (Q3 isolation):* status with three groups, one valid, one with a refused regex, one whose `accountId` is no longer connected → the two broken ones have `problem` and no `spent`, the valid one is complete, and the call is not `isError`. One more case: `matchJson` that passes zod but makes the SQL throw (a stub reader whose `query` throws for that match) → `problem: "Cannot evaluate: …"` while the others are intact.

**AT4 (integration, status and projection): "The status reports spending, limit and history facts, and projects the month from scheduled items plus the usual variable rest, never from a pace."** `tests/mcp/tools/spending-groups-status.test.ts`, real in-memory reader, fixed clock, one table of scenarios (synthetic rows, history from June to November 2026, connections synced the day before `asOf` unless stated):
- *Commit 3 (facts):* (a) **one purchase early in each month** (R$ 255 on the 3rd, limit R$ 300, asOf 2026-12-15) → `spent: "255.00"`, `limit.usedPercent: "85.0"`, `status: "approaching"`, `largest.sharePercent: "100.0"`, `byThisDay` with 6 months newest first, each `spent` = `monthTotal` = 255.00. (b) A group at exactly its limit → `approaching`; one cent over → `over`; ordering over > approaching > ok > no limit. (c) A group without a limit → `vsAverage: { previousMonths: 3, average, changePercent }` and no `limit` key. (d) **Q4:** a group whose match also catches a savings-pot deposit → `saved: { deposited, net }`, and `spent`/`limit` ignore it. (e) **#43:** a group matching a checking debit paired with a connected card's credit (same amount, 2 days apart) → the debit is not in `spent`, and `spent` equals `summarizeTransactions` with that match and `cardsBy: "date"`. (f) `dataThrough` lists the group's connections with the Q1 day, not the newest row. A connection synced yesterday whose last row is 15 days old still has `through` = the day before the sync.
- *Commit 5 (projection):*
  - **AC3:** scenario (a) → `projection.available`, `usualVariableRest.median: "0.00"`, `expected: "255.00"` (85%), `status` still `approaching`. A group that spends R$ 10/day across the month at 50% on the 15th (limit 300, `status: "ok"`) → `expected` above `"300.00"`, and `status` stays `ok`.
  - **AC4:** a R$ 100 monthly instalment (3/10 on 2026-10-20, 4/10 on 2026-11-20, history months with only instalment rows). asOf 2026-12-15 → `scheduledUpcoming.items: [{ source: "instalment", description: "<NAME> 05/10", amount: "100.00", expectedOn: "2026-12-20" }]`, `usualVariableRest.median: "0.00"`, `committed = expected = "100.00"`, `spent: "0.00"`. After 5/10 posts on 2026-12-20 (asOf 2026-12-21) → `spent: "100.00"`, `scheduledUpcoming.items: []`, `expected: "100.00"`.
  - **AC5:** a monthly R$ 39.90 recurrence on the 10th (June–November). asOf 2026-12-15, nothing posted in December → item `{ source: "recurring", expectedOn: "2026-12-10", late: true }`, and `committed` includes 39.90. The variable history excludes those occurrences.
  - **AC6 (rewritten):** (i) a connection synced 2026-12-12 (asOf 12-15, three days behind) → `cutoff: "2026-12-11"`, and the history rest is summed from the 12th. A history row on the 11th is outside the rest, one on the 12th inside. (ii) A stale connection (last sync 2026-09-01) with a group row in October → `available: true`, `incomplete: true`, `projection.staleConnections[0].connectionId` = it, with its reason; the stale bank's October row is left out of the variable rest; group-level `staleConnections` lists it. (iii) A stale connection whose only group row is from March 2026 → no `incomplete` key, and it appears in group-level `staleConnections` only. (iv) A fresh connection whose first cached row is 2026-10-01 → `available: false`, `reason` names 2 fully covered months, `committed` present.
  - Median: four history rests (10, 20, 31, 40) → `median: "25.50"`; `min`/`max` = 10.00/40.00; `expected = committed + median`.

**AT5 (core, pure tables): "Coverage, cut-off, projection arithmetic and catalog rules follow their stated rules."** `tests/core/spending-groups.test.ts`, `tests/core/group-coverage.test.ts`, `tests/core/spending-projection.test.ts`:
- `spendingGroupNameKey`: `"Délivery  Já"` = `"delivery ja"`. `limitStatus`: 79.9% ok, 80.0% approaching, 100% approaching, 100.01% over, remaining negative when over. `percentTenths` rounding (254/300 → 847). `bySeverity` table. `overlapWith`: 3/4 → hit, 2/4 → null, pick the larger of two, empty new set → null.
- `connectionFreshness`: a sync at 2026-12-15T02:00Z (still 12-14 in São Paulo) → `through` 2026-12-13; a sync later than today is capped at today; never synced → stale with no `through`. `coveredMonths` ignores stale connections; with no fresh group connection, all months count as covered. `cutoffOf` takes the oldest.
- `variableRest`: cutoff day 31 in a 30-day month → 0; cutoff day 0 → whole month; scheduled ids are left out; refunds are not netted (same as `spent`). `median` odd/even/rounding. `nextInstalment`: last on 2026-01-31 → 2026-02-28; complete plan → null. `scheduledUpcoming`: a future-dated cached instalment row in the month becomes the item with no projected duplicate; an inactive recurrence gives no item; `late` at `expectedOn === cutoff`.
- `tests/core/recurring-payments.test.ts` (commit 4): 29 occurrences → `transactionIds.length === 29`.

Supporting tests (required, not ATs): `tests/mcp/server.test.ts` (tool list + 5 names, instructions); `tests/mcp/tools/recurring-payments.test.ts` (the response is still capped at 24); `tests/mcp/tools/transactions.test.ts` / `compare-spending.test.ts` / `list-transactions` cases (descriptions mention `group`, never the old totals-tool name). Every tool parameter needs a test proving it reaches the request (`month`, `groups`, `force`, `monthlyLimitCents`, `group`). Existing exact-shape assertions are updated, never deleted.

---

## Implementation order (TDD)

**Step 0:** `git status && git log --oneline -1` must show `0d8cc5c` and a clean tree. `git fetch origin && git log --oneline origin/main -5`. If #23 merged meanwhile, `git rebase origin/main` (the branch is still empty) and see Rebase notes. Baseline: `npm test` and record the `tests N` count (≥ the 1965 from f8ceaef plus #56's additions).

**Commit 1:** AT2 storage + migration tests, AT3 catalog part, AT1 commit-1 part, AT5 catalog table → red. Migration `to: 4` → contract → `storage/spending-groups.ts` → wiring (`source.ts`, `result.ts`, `server.ts` `toolDeps`, `main.ts`, `fakeSource`) → `core/spending-groups.ts` (name key, overlap) → `spending-group-reads.ts` (`savedMatch`, `monthTotals`) → `spending-groups.ts` (four tools, `REGISTRARS` appended after `registerPreviewSpendingGroup`) → green. Plan copy. CI sequence → `feat: save spending groups in the user's data, refusing near-duplicates unless forced`.

**Commit 2:** AT1/AT3 commit-2 parts → red. `group` field + `validateGroupOrMatch` + `resolveGroupFilter` + three handlers + three description sentences → green. CI → `feat: filter transactions by a saved spending group, counting cards by purchase date by default`.

**Commit 3:** AT4 facts, AT3 isolation, AT1 commit-3 part, AT5 coverage → red. `group-coverage.ts`, the `spending-groups.ts` status helpers, `spending-groups-status.ts` + `-format.ts` (no `projection` key yet), registrar, description → green. CI → `feat: report every spending group's month against its limit and its history`.

**Commit 4:** core test asserts the full id list, tool test asserts 24 → red on the tool side only after the change → move the cap to the formatter → green. CI → `refactor: keep every occurrence of a recurring payment and cap the ids only in the response`.

**Commit 5:** AT4 projection rows, AT5 projection tables → red. `spending-projection.ts`, shared context (recurrences, plans) in the status tool, `projection` in the formatter, description paragraph → green. CI → `feat: project where each spending group ends the month from what is scheduled and what usually varies`.

**Commit 6:** AT1 instructions part → red. `instructions.ts` + `createServer` option → green. Humanize the text and count the words. CI → `feat: tell clients how to use the server and its spending groups at initialize`.

**Commit 7:** ADR-0019, `docs/adr/README.md` row (after 0018), README (tool list + "Spending groups" section: what a group is, the workflow, purchase date, limit vs projection, stale/`incomplete`). Humanize all prose. CI → `docs: record how spending groups are stored, evaluated and projected` (body `Closes #45`).

**ADR-0019** `docs/adr/0019-spending-groups-saved-matches-revalidated-and-projected.md` (MADR default template, `status: accepted`, `date: 2026-12-17`, `decision-makers: Marcus Xavier`). Title: "Save spending groups as normalized matches in data.db, revalidate them on every read, and project the month from scheduled items plus the usual variable rest (refines 0015 and 0016)". Context: drift of re-derived matches; the daily check; the probe findings (a quiet account's newest row 8–15 days before its sync; 0/215 instalments carry the purchase date; only 2 future rows in the cache; one connection stale since September). Decision, one paragraph per element: storage form and no version field (Q3, the DATA-migration rule for a breaking grammar change); per-group isolation; `group` defaults to purchase date (Q2); data-through = day before last sync (Q1); stale → `incomplete`, never unavailable (Q5); coverage over fresh connections, ≥ 3 months; median of the variable rest; scheduled = instalment counter or active recurrence; next instalment by day of month (Q6); status from spending only, `saved` shown (Q4). Considered options, each with its real strongest argument and its bad consequences: a `matchVersion` field with converters (explicit, but conversion code for versions that do not exist); refuse the whole status on any broken group (simple, but one group hides all others from the daily check); data-through = newest row (the issue's text; inflates the projection for quiet accounts, measured in the probe); **unavailable on a stale connection** (the issue's original AC6: honest, but a long-stale bank leaves a group with no projection for months even though the fresh banks carry it); **stale connections listed without marking the projection** (always a number, but an agent cannot tell the number misses a bank); linear pace (rejected by the issue: one purchase on the 5th looks like 3× the limit); the bill-cycle instalment projection (aligned to bills, but a bank call per card and a date that is not when the instalment shows by purchase date). Consequences: Good — one number per group across tools, a broken group fails alone, no network for the projection. Bad — a problem only shows when someone reads; a bank that posts days after the sync makes the cut-off late and slightly understates; a bank that moves an instalment's day gives a false `late` for a few days; weekly recurrences with an occurrence already posted add nothing more for the month; a stale bank's missing days are not estimated, only flagged; `listSpendingGroups` cannot see an unknown account without loading. Confirmation: AT3/AT4.

---

## Own calls (not covered by Marcus's decisions)

1. **No new reader/store method for coverage.** `dataFrom` (first row per connection) is computed in core from the whole-cache read the status needs anyway for recurrences. The brief proposed a `dataFrom` store method. This keeps `TransactionStore`/`storage/transactions.ts` untouched, avoiding a conflict with #23.
2. **`largest` without editing `aggregate.ts`:** a row is spent when `aggregate([row], today).spentCents > 0`, so `classify` stays private and the only place that decides, and the #23 hotspot is untouched.
3. **`listSpendingGroups` revalidates the grammar/regex policy only** (no `reader.load`, per the issue's "no computation, cheap"). An unknown `accountId` surfaces in the status and the `group` filter, which load accounts. Q3 lists both places for `problem`; this is the one gap, see Deviations.
4. **An unavailable connection does not refuse the status** (Q3's isolation spirit): top-level `unavailable` + `notice`, and its rows are absent. Mixed currencies still refuse the call.
5. **Membership read vs totals:** one `reader.query` per group over the whole cache, with the match, gives the membership ids (recurrence/plan ownership, stale connections). Every money figure comes from `readSpendingPeriod`.
6. **"Computed from the fresh connections" (Q5)** is read as: cut-off, coverage and the history variable rest use fresh connections' rows only, while `spent`/`committed` use every row actually posted (it is real money and keeps AC1's equality).
7. **A cut-off before the status month** (a fresh connection whose last sync is in the previous month) counts as day 0: the rest is the whole month.
8. **A group with no rows in the window:** no group connections, so every month is covered, cut-off = asOf, and the projection = committed.
9. **`byThisDay` uses `asOf`'s day** and lists only covered months, at most 6. `vsAverage` uses the covered months among the 3 previous.
10. **Thresholds and ordering:** 80% inclusive → approaching; exactly 100% → approaching; `over` only above. Broken groups sort last. Percent rounding is half away from zero, like `compareSpending`.
11. **Overlap:** over the preview window, counted by rows, `> 50%` of the new match's rows. Broken stored groups are skipped. Not re-checked on update.
12. **Instalment item description:** normalized description + `NN/TT` of the expected instalment. A future-dated cached instalment row in the month becomes the item itself (no projected duplicate).
13. **One ADR (0019), not two.** Storage/revalidation and the projection are arguably separate decisions, but Marcus assigned the Q3 and Q5 records to 0019 and 0020 is "only if truly needed".
14. **`month` input** on the status: `YYYY-MM`, not after the current month. A past month uses its last day as `asOf`.
15. **`saveSpendingGroup` returns the overlap as normal content** (`created: false`), not `isError`: it is an expected outcome the agent acts on.

## Deviations from Marcus's decisions

- **None in substance.** Near-deviation (own call 3): an unknown `accountId` is not flagged by `listSpendingGroups`, because that would require `reader.load` (a bank call), which the issue rules out for that tool. The status and the `group` filter flag it. If Marcus wants it in the list too, it costs a load per list call.

## Rebase notes

- **#43 is in the base** (`0d8cc5c`); nothing to do.
- **If #23 merges before this PR** (expected order #43 → #23 → #45): rebase `feat/45-spending-groups` on `origin/main` before the Finish Line. Expected conflicts: `src/storage/migrations.ts` (#23 appends CACHE `to: 7`, this PR DATA `to: 4`: keep both), `src/core/contracts.ts` (append after #23's changes), the long description strings in `transactions.ts`/`list-transactions.ts`/`compare-spending.ts` (keep #23's text, re-append the `group` sentence at the end), `README.md` tool list, `docs/adr/README.md` (rows in numeric order: 0018, 0019, 0021), `tests/mcp/server.test.ts` tool list (append this PR's 5 names after #23's). Re-run the full CI sequence after the rebase.

## Risks (specific)

- **Status cost:** per group, ~1 membership query + 7 period reads (each with #43's candidate read) ≈ 15 queries, plus one whole-cache read and recurrence detection per call. Thousands of rows: fine. If the suite or a live call slows visibly, read the 7 months as one range and split in memory (`aggregate` by `GROUP_BY.month`) in date mode.
- **Fixture staleness:** any test that forgets `lastUpdatedAt` sees every connection stale → `incomplete` everywhere. The status test helper sets it by default.
- **Real clock in e2e:** AT1 uses day 1 of the current month. On the 1st, `asOf` = day 1, and the facts still hold.
- **Complexity ceiling:** keep functions under complexity 6 / 50 lines. The status orchestration is split into `readContext`, `evaluateGroup`, `historyOf`, `projectionOf`. No ternaries.

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket step. Run every step in order without asking.

Base branch: `origin/main` · Branch: `feat/45-spending-groups` · Ticket: GitHub issue `#45` (MarcusXavierr/cata-centavo; no project-board step)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created or modified. Nothing else.

Working directory: the branch's checkout. User rule: tests **and** linter before **every** commit (all seven, and any fix commit), in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

### Basic Package
1. **Tests:** first the related files: `node --test tests/core/spending-groups.test.ts tests/core/group-coverage.test.ts tests/core/spending-projection.test.ts tests/core/recurring-payments.test.ts tests/storage/spending-groups.test.ts tests/storage/migrations.test.ts tests/mcp/spending-groups.test.ts tests/mcp/server.test.ts tests/mcp/match.test.ts tests/mcp/tools/spending-groups.test.ts tests/mcp/tools/spending-group-filter.test.ts tests/mcp/tools/spending-groups-status.test.ts tests/mcp/tools/recurring-payments.test.ts tests/mcp/tools/transactions.test.ts tests/mcp/tools/compare-spending.test.ts tests/mcp/tools/preview-spending-group.test.ts tests/mcp/tools/closing-days.test.ts`. Then the full suite as CI runs it: `set -o pipefail; npm test 2>&1 | tee test-output.txt && grep -qE "^(#|ℹ) tests [1-9]" test-output.txt && grep -qE "^(#|ℹ) fail 0" test-output.txt`. All pass, and the count is above the Step 0 baseline.
2. **Lint / format:** `npm run lint` (CI's `eslint src tests`; the user rule wants the full CI step). While iterating: `npx eslint <changed .ts files> --format ./tools/eslint-formatter-agent.js`. Errors fail (`local/complexity-ceiling` included). `max-lines` (500) is a warning: do **not** split a file just for size (ADR-0017). CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps` (`src/core/` imports nothing from storage/mcp/pluggy; no cycles; no orphans, so every new module must be imported). Fix every error in code, never with ignores or baselines.
   - N/A: `npm run build` and the `floor` job (build steps); `npm run coverage` (a report); mutation testing (not planned for this issue).

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm the problem is real, comes from this branch, and that the fix respects the project's rules (CLAUDE.md, ADR-0015/0016/0018/0019, the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread. Reject any finding that undoes a Marcus decision (Shape, Q1–Q6, rewritten AC6) and cite the decision.

Before staging any committed doc (`docs/plans/2026-12-17-spending-groups-plan.md`, ADR-0019, README): grep them for local paths and harness notes and rewrite any hit generically. `git diff origin/main...HEAD | grep -n "get""Transactions\b"` must find nothing but the `Bank` interface method. No raw personal financial values anywhere (tests use synthetic data). Added lines containing `***` (masked text) are a stop: `git diff --staged | grep -n '^+.*\*\*\*'` must be empty except intentional Markdown.

4. **Implementation review:** stage the changed files by name (never `git add -A` / `.`). Run `flagrare:implementation-review` in a fresh session, separate from the one that implemented. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit the feature:** seven commits (Conventional Commits, as in `git log`), each preceded by a green Basic Package on **that commit's tree**. If the work arrived in one pass, split it by staging files by name or with `git add -p`, or with patch files (`git diff > rest.patch`, `git checkout -- <files>`, test, commit, `git apply rest.patch`). **Never `git stash pop`**: worktrees share one stash list. If a stash is unavoidable, record its SHA, `git stash apply <sha>`, and drop only that entry.
   - **Commit 1:** `feat: save spending groups in the user's data, refusing near-duplicates unless forced`. `src/storage/migrations.ts`, `src/storage/spending-groups.ts` (new), `src/core/contracts.ts`, `src/core/spending-groups.ts` (new: name key, overlap), `src/mcp/source.ts`, `src/mcp/tools/result.ts`, `src/mcp/server.ts`, `src/bin/main.ts`, `src/mcp/tools/spending-group-reads.ts` (new), `src/mcp/tools/spending-groups.ts` (new), `tests/fakes/fake-source.ts`, `tests/storage/spending-groups.test.ts`, `tests/storage/migrations.test.ts`, `tests/core/spending-groups.test.ts`, `tests/mcp/tools/spending-groups.test.ts`, `tests/mcp/spending-groups.test.ts` (commit-1 part), `tests/mcp/server.test.ts` (tool list), `docs/plans/2026-12-17-spending-groups-plan.md`.
   - **Commit 2:** `feat: filter transactions by a saved spending group, counting cards by purchase date by default`. `src/mcp/tools/transaction-input.ts`, `src/mcp/tools/spending-group-reads.ts`, `src/mcp/tools/transactions.ts`, `src/mcp/tools/list-transactions.ts`, `src/mcp/tools/compare-spending.ts`, `tests/mcp/tools/spending-group-filter.test.ts` (new), `tests/mcp/spending-groups.test.ts`, description assertions in `tests/mcp/tools/transactions.test.ts`/`compare-spending.test.ts`.
   - **Commit 3:** `feat: report every spending group's month against its limit and its history`. `src/core/group-coverage.ts` (new), `src/core/spending-groups.ts`, `src/mcp/tools/spending-groups-status.ts` (new), `src/mcp/tools/spending-groups-status-format.ts` (new), `src/mcp/server.ts`, `tests/core/group-coverage.test.ts`, `tests/core/spending-groups.test.ts`, `tests/mcp/tools/spending-groups-status.test.ts` (facts), `tests/mcp/tools/spending-groups.test.ts` (isolation), `tests/mcp/spending-groups.test.ts`, `tests/mcp/server.test.ts`.
   - **Commit 4:** `refactor: keep every occurrence of a recurring payment and cap the ids only in the response`. `src/core/recurring-payments.ts`, `src/mcp/tools/recurring-payments-format.ts`, `tests/core/recurring-payments.test.ts`, `tests/mcp/tools/recurring-payments.test.ts`.
   - **Commit 5:** `feat: project where each spending group ends the month from what is scheduled and what usually varies`. `src/core/spending-projection.ts` (new), `src/mcp/tools/spending-groups-status.ts`, `src/mcp/tools/spending-groups-status-format.ts`, `tests/core/spending-projection.test.ts`, `tests/mcp/tools/spending-groups-status.test.ts`.
   - **Commit 6:** `feat: tell clients how to use the server and its spending groups at initialize`. `src/mcp/instructions.ts` (new), `src/mcp/server.ts`, `tests/mcp/server.test.ts`.
   - **Commit 7:** `docs: record how spending groups are stored, evaluated and projected` (body: `Closes #45`). `docs/adr/0019-spending-groups-saved-matches-revalidated-and-projected.md`, `docs/adr/README.md`, `README.md`.
   - Never stage `CHANGELOG.md`, `.github/workflows/`, or anything outside these lists without a reason in the report.
5. **Bug review:** load `skill_view(name="plan-finish-line", file_path="reviewer-brief.md")` and run its brief in that fresh session against `git diff origin/main...HEAD`, split into file groups per the brief's size table (core / storage / mcp / tests / docs), without consulting this plan or the issue.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** `git push -u fork HEAD` (remote `fork` = `https://github.com/marcusxavier-scrumlaunch/cata-centavo.git`). Then `flagrare:open-pr` as a cross-repo PR, shaped like #54/#56 (`gh pr view 56 --repo MarcusXavierr/cata-centavo --json body`): body in `pr-body.md` (Summary / Code / Testing, humanized, no sandbox paths), containing `Closes #45` and covering: the five tools and the `group` filter (Q2 default); DATA migration `to: 4`; revalidation on read and per-group isolation (Q3); the projection method, Q1 data-through, **AC6 as rewritten by Q5** (stale → `incomplete`, never unavailable); Q6 instalments; the recurring-ids refactor (no wire change); instructions word count; ADR-0019; own call 3 (list does not flag unknown accounts). Then `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:feat/45-spending-groups --title "feat: spending groups with an optional monthly limit, a status check, and server instructions" --body-file pr-body.md`. If the push is refused, stop after the local commits and report the exact commands.
9. **Ticket:** no board step. Confirm the PR body contains `Closes #45` and record it in the report.
10. **Post-PR verification:** with `N` = the new PR number, `gh pr view N --repo MarcusXavierr/cata-centavo --json closingIssuesReferences,mergeable,statusCheckRollup`. `closingIssuesReferences` must include issue 45 (if not, `gh pr edit N --repo MarcusXavierr/cata-centavo --body-file pr-body.md` and re-check). `mergeable` should be `MERGEABLE`. `CONFLICTING` means #23 landed: rebase per Rebase notes, re-run the Basic Package, `git push --force-with-lease fork HEAD`, re-check. Wait for checks (`gh pr checks N --repo MarcusXavierr/cata-centavo --watch`). A red check from this branch gets fixed (Basic Package → `fix:` commit → push). A check that is also red on `origin/main` is reported, not fixed.

Final report: PR URL, `Closes #45` present, `closingIssuesReferences`/`mergeable`/checks state, the test count vs. baseline, each review finding applied or rejected with its reason, every `N/A` and fallback.
