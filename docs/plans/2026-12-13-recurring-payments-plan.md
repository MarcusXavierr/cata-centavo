# listRecurringPayments Implementation Plan (#30)

**Goal:** Ship a `listRecurringPayments` MCP tool that finds subscriptions, fixed bills and recurring income in the local cache with a pure detector in `src/core/`. Pluggy's `enrichment-api/recurring-payments` returns 403 on every connection, so this does not depend on it.

**Architecture:** The handler copies the shape of `listInstalmentPlans` (`src/mcp/tools/instalment-plans.ts`): `prepare()` (Zod plus source plus reader), then `connectionsToLoad`, then `reader.load`, then `reader.query` over the whole cache up to today, then a pure `detectRecurringPayments` in `src/core/`, then a formatter that returns `{ debits, credits, dataThrough, unavailable?, notice? }`. Storage, `TransactionStore`, `TransactionReader` and `contracts.ts` stay untouched. The tool makes no Pluggy call of its own: no `getBills` and no recurring-payments endpoint. The only network traffic is the shared read-through in `reader.load` (decision P1=A).

**Runtime:** Node 26.

**Repo convention on plans:** `docs/plans/` keeps English `YYYY-MM-DD-<topic>-plan.md` / `-design.md` files, committed with their feature (`c99f35a chore: add docs` landed the instalment-plans plan inside PR #20). **The implementer copies this file to `docs/plans/2026-12-13-recurring-payments-plan.md` and commits it with the feature** (staged by name in Finish Line step 4.2). No separate design doc: the decisions below and the intake brief cover it.

---

## Decisions in force (user, final)

P1=A reader.load as usual, no feature-specific Pluggy call. P2=A no dates, whole cache, inputs `connectionId?`, `accountId?`, `includeInactive?`. P3=A exclude instalments, except wrapped-counter families (ANUIDADE DIFERENCIADA), which count as recurring. P4=A exclude `isSelfTransfer` rows. P5=A exact stable amounts, a persistent step change is reported with `previousAmount`, minimums monthly ≥3 / weekly ≥4 / yearly ≥2, intervals 25–35 / 6–8 / 350–380 days. P6=A active only by default, measured against the connection's `dataThrough` at about 1.5× the cadence. P7=A partial result plus `unavailable` plus `notice`. P8=A key = `document ?? descriptionNorm`, local function, no dependency on #26. P9=A response shape as listed under "Wire format".

## Detection rules (what "done" means in code)

`detectRecurringPayments({ rows, dataThrough })` in `src/core/recurring-payments.ts`. `rows` are `DerivedTransaction[]` in any order. `dataThrough` is a `ReadonlyMap<connectionId, YYYY-MM-DD>`. The function returns `{ debits, credits }`, each a list of `RecurringPayment` that includes inactive series with `status`. The tool filters inactive ones out.

1. **Candidates.** Drop `isSelfTransfer(row)` (`src/core/self-transfer.ts`). Drop instalment rows (`instalmentNumber !== null && instalmentTotal !== null && instalmentTotal >= 2`, the same rule as `debitRows` in `src/core/instalment-grouping.ts:29`) **unless** the row's `accountId|description` family contains a wrapped row (see step 2). Rows dated after today never arrive, because the handler queries `to: today`.
2. **Wrap detection, extracted, not duplicated.** Move `trackInstalmentHistory` and `isCompletedInstalment` out of `src/core/bill-rows.ts:153-185` into a new `src/core/instalment-wrap.ts` exporting `wrappedInstalmentRowIds(rows): ReadonlySet<string>`. The new function must not depend on input order (`reader.query` returns DESC and `cardRows` returns ASC): it finds each family's first completion date in one pass, then flags the rows dated after it in a second. It keys by `accountId|description`, using the **raw** description, because `descriptionNorm` strips the `n/m` marker. Adding `accountId` to the key changes nothing for `partitionBillRows`, which only ever sees one card. `partitionBillRows` calls the extracted function once before its loop, and its exported shape (`wrappedInstalmentRowIds` in `BillRowPartition`) stays identical. `tests/core/bill-rows.test.ts` must stay green without edits, which is the refactor proof.
3. **Grouping.** Key = `document ?? descriptionNorm` (local function `recurrenceKey`, P8). Group by `key | direction | currency`, where direction is `amountCents < 0` → debit and `> 0` → credit. Currency is part of the key so cents in different units never mix. This was a non-blocking assumption in the brief, and `summarizeTransactions` already guards currency the same way with `oneCurrency`. A group can span accounts (`accountIds` is plural).
4. **Amount runs.** Sort the group oldest first. Split it into consecutive runs of equal `amountCents`. **Drop every run of length 1** (one-off charges, a prorated first charge), then merge runs that became adjacent with the same amount. What remains is the series. Consequence of P5=A: a price change needs two charges at the new price before it is reported. One new charge alone is treated as a one-off, and the series keeps the old price.
5. **Cadence and chain.** Cadence table (`const CADENCES`, no enum): `weekly {band 6–8, min 4, staleAfter 10}`, `monthly {band 25–35, min 3, staleAfter 45}`, `yearly {band 350–380, min 2, staleAfter 547}`. Bounds are inclusive and `staleAfter` = floor(1.5 × nominal 7/30/365). The **last** gap in the series picks the band. The chain extends backwards while every gap stays in that band. `occurrences` = chain length, and it must reach the band's `min`. No band, or too short, means not recurring.
6. **Presentation per chain.** `latestAmount` = amount of the last run. `previousAmount` = amount of the run before it, present only when the chain has more than one run. `amountChanged` = whether `previousAmount` is present. `typicalAmount` = the most frequent amount in the chain, ties broken by most recent. `lastDate` = last row's `localDate`. `status` = `active` when `daysBetween(lastDate, dataThrough.get(lastRow.connectionId)) <= staleAfter`, else `inactive`. The `?? lastDate` fallback is only there for the type: the series' own rows guarantee an entry. `nextExpectedDate` (active only): monthly = same day of month as `lastDate` in the next month, clamped to month end (01-31 → 02-28). Weekly = +7 days. Yearly = +1 year (02-29 → 02-28). `transactionIds` = chain ids newest first, capped at 24. `accountIds` = distinct, sorted. `name` = latest row's `counterpartyName ?? descriptionNorm`. `category` = latest row's `category`.
7. **Order.** Each list is sorted by |typicalAmount| descending, then `name` ascending.

Date math (`daysBetween`, month and year advance) stays local to the cadence module, done with `Date.UTC` on `YYYY-MM-DD`. Nothing else needs it yet.

## Wire format

```
{ debits: Item[], credits: Item[],
  dataThrough: [{ connectionId, through }],
  unavailable?: [{ connectionId, kind, message }],   // only when non-empty
  notice?: string }
Item = { name, key, cadence: "weekly"|"monthly"|"yearly", status: "active"|"inactive",
         currency, typicalAmount, latestAmount, previousAmount?, amountChanged,
         lastDate, nextExpectedDate?, occurrences, transactionIds (≤24, newest first),
         accountIds, category }
```

Amounts are signed decimal strings via `toDecimal` (negative = money out, as in `listTransactions`). Serialization goes through `prune`, which strips null/undefined only, so `amountChanged: false` and `[]` survive. `status` comes from P6 and `currency` from step 3. Both are additions to the P9 list.

## Files

- **new** `src/core/instalment-wrap.ts`: the extracted wrap detection.
- **edit** `src/core/bill-rows.ts`: use it, delete the moved functions.
- **new** `src/core/recurring-payments.ts`: `detectRecurringPayments`, types, candidates and grouping, presentation.
- **new** `src/core/recurring-cadence.ts`: `CADENCES`, amount runs, chain, `daysBetween`, next date. The split exists because of the 250-line and 50-line-per-function lint sensors. Merge the two files if the result stays under the limits.
- **new** `src/mcp/tools/connections.ts`: `connectionsToLoad` and `unavailableNotice`, moved out of `instalment-plans.ts` and `instalment-plans-format.ts`, which then import them. This is the second tool needing both. `list-transactions.ts` keeps its inline notice so #26's diff stays clean.
- **new** `src/mcp/tools/recurring-payments.ts`: description, schema, `registerListRecurringPayments`, `handleListRecurringPayments`.
- **new** `src/mcp/tools/recurring-payments-format.ts`: `serializeResponse`.
- **edit** `src/mcp/server.ts`: one import, plus `registerListRecurringPayments` in `REGISTRARS` after `listInstalmentPlans`.
- **new** `tests/core/instalment-wrap.test.ts` (small), `tests/core/recurring-payments.test.ts`, `tests/mcp/tools/recurring-payments.test.ts`.
- **edit** `tests/mcp/server.test.ts`: tool name list plus the e2e call.
- **edit** `README.md`: tool line under **Transactions**, and one "What it cannot see" bullet saying variable bills (electricity, salary that moves) are not detected because only exact repeating amounts count. Run the prose through `humanizer`.
- **not touched:** `CHANGELOG.md`, which is written by hand at release time (CLAUDE.md "Releasing"); `src/storage/**`; `.github/workflows/**`.
- **new** `docs/plans/2026-12-13-recurring-payments-plan.md`: a copy of this plan.

## Tool description (3-part template, CLAUDE.md)

```
Lists subscriptions, fixed bills and recurring income detected in the cached transactions.

Use this tool when:
- The user asks which subscriptions or fixed bills they pay, or what income arrives regularly.
- The user asks whether a recurring charge went up.
- You need the expected date of the next charge before judging upcoming spending.

Returns: `debits` and `credits`, one entry per recurrence with its name, cadence (weekly, monthly or yearly), typical and latest amount, the previous amount when the price changed, the last and next expected date, how many times it occurred and up to 24 transaction ids. Only charges that repeat at the same exact amount count, so bills that vary month to month are not listed. Instalment purchases and transfers between the user's own accounts are excluded; an annual fee billed as a never-ending instalment counter is included. Active recurrences only unless includeInactive is set. `dataThrough` states how recent each connection's data is; if a connection is unavailable, the others are still listed with a notice.
```

Schema: `z.object({ accountId: z.string().min(1).optional(), connectionId: z.string().min(1).optional(), includeInactive: z.boolean().default(false) })`. An unknown `accountId` is `isError` content: `Unknown account X: not found.`, the same as `selectCards` in instalment-plans, except that any account type is allowed. An unknown `connectionId` narrows to nothing and gets the "unavailable or not configured" notice, the same as `connectionsToLoad`.

## Design patterns

- **Pipes and Filters** for the detector (candidates → groups → amount runs → cadence chain → presentation). Each stage is a small pure function over plain arrays, which keeps each one inside the complexity-6 and 16-statement lint ceilings, and Stryker can mutate each rule on its own.
- **Table-driven specification** (`CADENCES`) instead of a Strategy per cadence. The three cadences differ only in numbers and a date-advance function, so one table row each keeps band, minimum and staleness in one place and makes the boundary table tests read straight off it.
- **Extract Function / shared module** for wrap detection (`instalment-wrap.ts`). Two consumers (bill summary and recurring) need the same "counter restarted after completing" rule, and duplicating it would let them drift on the designed false positive documented at `bill-rows.ts:153`.
- The handler is a **Facade** over load → query → detect → serialize, the same layout as `listInstalmentPlans`. No new abstraction is introduced.

## Acceptance tests (write first, red → green)

Behaviour through public surfaces only. Integration tests drive `handleListRecurringPayments` with `fakeSource(...)`, which is a real `createTransactionReader` plus a real in-memory SQLite store plus the recording fake bank. They use `fixedClock(new Date("2026-07-30T12:00:00.000Z"))` and assert on the parsed JSON payload. The only fake is the Pluggy boundary (`fakeBank`). No assertions on calls into code we own.

1. **E2E, AC1 + AC4: a six-month streaming charge comes back through the assembled server with no feature-specific Pluggy call.** In `tests/mcp/server.test.ts`: `createServer({ source: fakeSource({ transactions: { <card>: six tx() rows "NETFLIX.COM", -5_590, on the 5th of 2025-01..2025-06 } }) })`, connected with an `InMemoryTransport` client, `callTool({ name: "listRecurringPayments", arguments: {} })`. Expect exactly one `debits` item: `cadence: "monthly"`, `typicalAmount: "-55.90"`, `latestAmount: "-55.90"`, `amountChanged: false`, no `previousAmount`, `lastDate: "2025-06-05"`, `nextExpectedDate: "2025-07-05"`, `occurrences: 6`, `status: "active"`, the six ids newest first, and `credits: []`. `source.bank.calls` contains no `bills:` entry: the only Pluggy calls are the shared account and transaction read-through. `listTools` includes `listRecurringPayments`. The dates are fixed and in the past, because the server uses the real clock: `dataThrough` equals the last row, so the result is deterministic.
2. **AC2: a persistent price increase reports both amounts.** Handler test: monthly "SPOTIFY" rows at -2_190 ×4, then -2_390 ×2. Expect `previousAmount: "-21.90"`, `latestAmount: "-23.90"`, `amountChanged: true`, `occurrences: 6`. In the same table, a stable series has `amountChanged: false` and no `previousAmount` key.
3. **AC3 + P3 + P4: instalments, one-offs, self-transfers and bill payments are not recurring, but a wrapped annual-fee counter is.** Handler test. On one card, at the same merchant "LOJA X": an instalment plan 1/6..4/6 at a fixed amount on monthly dates, plus two one-off charges at other amounts. On a bank account: a monthly credit card bill payment (`categoryId "05100000"`) and a monthly transfer to an own account (`"04000000"`) at fixed amounts. Plus the rows of `tests/fixtures/annual-fee-card.ts` (ANUIDADE DIFERENCIADA, counter 6..12 then 1..5, -5_500). Expect `debits` to contain only ANUIDADE DIFERENCIADA (`monthly`, `typicalAmount: "-55.00"`, `occurrences: 12`), with nothing for LOJA X, the bill payment or the transfer.
4. **P6 + P7 + inputs: inactive series are hidden unless asked, unavailable connections degrade to a notice, and filters reach the query.** Handler table test: (a) a monthly series whose last charge is more than 45 days before its connection's `dataThrough` is absent by default and present with `status: "inactive"` and no `nextExpectedDate` under `includeInactive: true`. (b) With one connection in fakeSource's `unreachable`, the healthy connection's recurrence is still listed, and the payload carries `unavailable` (with that `connectionId`) plus `notice`. (c) `accountId` restricts results to that account's series, and an unknown `accountId` is `isError` with `Unknown account`. (d) `connectionId` restricts results to that connection. (e) A monthly salary credit at a fixed amount lands in `credits`, not `debits`.

Supporting tests (not ATs, still required): table tests in `tests/core/recurring-payments.test.ts` against `detectRecurringPayments` only, for the pure logic Stryker mutates. Cases: band edges per cadence (24/25/35/36, 5/6/8/9, 349/350/380/381 days); minimum counts (monthly 2 vs 3, weekly 3 vs 4, yearly 1 vs 2); `staleAfter` edges (45/46 for monthly, 10/11, 547/548); month-end clamp (01-31 → 02-28, 2028-01-31 → 2028-02-29), and yearly 2028-02-29 → 2029-02-28; a single trailing new price stays a one-off; a one-off in the middle of a series is dropped and the runs merge; the chain restarts after a gap outside the band; grouping uses `document` when present (two description spellings, one CNPJ → one item) and `descriptionNorm` otherwise; the same key in two currencies yields two items; the `transactionIds` cap is 24, with `occurrences` still the full count; sort order; `typicalAmount` mode with ties broken by most recent. `tests/core/instalment-wrap.test.ts`: input order does not matter (DESC = ASC), and the same description on two accounts does not cross-wrap.

## Implementation order (TDD)

1. Extract `src/core/instalment-wrap.ts` (red: `instalment-wrap.test.ts`; green; `tests/core/bill-rows.test.ts` and `tests/mcp/tools/bill*.test.ts` stay green untouched).
2. Detector core table tests → `recurring-cadence.ts` → `recurring-payments.ts`.
3. Write ATs 2–4 red → `connections.ts` extraction (instalment-plans tests stay green) → handler plus formatter → green.
4. AT1 red (name list plus e2e call) → `server.ts` registration → green.
5. README.
6. `npm run mutation` (CLAUDE.md, on demand because `src/core` tests changed). Read survivors in `recurring-*.ts` and `instalment-wrap.ts`, then either add the missing assertion or suppress with a reason. This is not a Finish Line gate.

## Risks (specific)

- **Persistent-step rule delays "did Spotify go up?" by one cycle.** One new price looks like a one-off until it repeats (P5=A, chosen deliberately). The description says only exact repeating amounts count. A follow-up could promote a trailing single charge that lands on the expected date.
- **Wrap false positive inherited from `bill-rows`.** Two separate instalment purchases with the same raw description, the second starting after the first completes, are flagged wrapped. They then count as recurring if they also repeat monthly at one amount. Same trade-off as today, now shared in one place.
- **Card rows have no `document`**, so card subscriptions group on `descriptionNorm`. A merchant that changes its descriptor splits into two series. Without real data there is no evidence for a fuzzier key (CLAUDE.md: no defensive code).
- **Annual fee shows in two tools** (`listInstalmentPlans` as two plans with `renewal`, and here as a monthly recurrence). Accepted with P3=A.
- **Parallel branches:** #26 and #28 will conflict trivially in `src/mcp/server.ts`, `tests/mcp/server.test.ts` and `README.md`. `CHANGELOG.md` is not touched here. If #26 makes a `TransactionFilter` field required, `toFilter` here needs a one-line rebase fix.

---

## Finish Line

Base branch: `main` · Branch: `feat/30-list-recurring-payments` · Ticket: GitHub issue `#30` (no project board).

### Basic Package
1. **Tests:** the related files first (`node --test tests/core/instalment-wrap.test.ts tests/core/recurring-payments.test.ts tests/core/bill-rows.test.ts tests/core/instalment-plans.test.ts tests/mcp/tools/recurring-payments.test.ts tests/mcp/tools/instalment-plans.test.ts tests/mcp/tools/bills.test.ts tests/mcp/server.test.ts`), then the full suite as CI runs it (`npm test`). All pass.
2. **Lint:** `npx eslint <changed .ts files> --format ./tools/eslint-formatter-agent.js` (CI runs `npm run lint`, narrowed here to the changed files).
3. **Static analysis:** `npm run typecheck`, then `npm run deps`. Neither narrows: `tsc` needs the whole program and dependency-cruiser the whole graph. N/A: `npm run build`, the `floor` job and `npm run coverage`, which CI runs as a build or a report rather than a gate.

Tests and lint run before every commit.

### Review and ship
4. Implementation review of the staged change; apply the verified findings before committing.
5. Commit: `feat: detect recurring payments from the cache (listRecurringPayments)`, body `Closes #30`.
6. Bug review of `git diff origin/main...HEAD`; judge each finding, and if anything changed, run the Basic Package again and commit the fixes (`fix: <what>`).
7. Push and open the PR against `main` with `Closes #30` in the body.
