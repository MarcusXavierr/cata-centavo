# One instalment grouping, used by getBillSummary too: Implementation Plan (#22)

**Goal:** `getBillSummary`'s `impliedCents` stops grouping instalments on its own (`description | instalmentTotal` inside the open cycle, plus the "wrapped counter" heuristic). It is derived from the same plan identity `listInstalmentPlans` uses. `listRecurringPayments` (#30) moves from the wrap heuristic onto that identity's renewal segments. `src/core/instalment-wrap.ts` is deleted. The "future cycle" predicate exists once. The output format of every tool stays the same.

**Architecture:** The plan-identity pipeline (`debitRows → bucketByInstant → reconcileResiduals → segmentResiduals`, all in `src/core/instalment-grouping.ts`) and the cycle placement that `src/core/instalment-plans.ts` runs privately today (`cycleContext`, `cycleOfRow`, `positionsOf`, `resolveOffsets`) get pulled into two small exported core modules. Three consumers read them: `deriveInstalmentPlans` (unchanged output), a new `impliedInstalmentCents` for the bill summary, and `detectRecurringPayments`. The bill summary already holds everything the identity needs (`rows`, `bills`, `openCycle`, `today` in `src/mcp/tools/bill-summary.ts:47-99`), so this adds no Pluggy call. `bill-rows.ts` keeps partition, posted and materialized, and gets `impliedCents` passed in.

**Runtime:** Node 26 (the default `node`).

**Naming rule:** the transaction-totals tool is `summarizeTransactions` since 0.4.0. Never write its pre-0.4.0 name in code, docs, descriptions or tests.

---

## Decisions in force (Marcus, final)

| # | Decision |
|---|---|
| 22-Q1 = A | Renewal plans (`renewal: true`) are **excluded** from `impliedCents`. AC4 is guaranteed when purchase instants separate the purchases. The remaining false positive is documented in ADR 0009 and the research note: a second same-description purchase without `purchaseDate` and with only one cached instalment, starting at 1 after the first completed. |
| 22-Q2 = A | Recurring-payment detection moves onto plan-identity renewal segments. **Delete** `src/core/instalment-wrap.ts` and `tests/core/instalment-wrap.test.ts`. Record this in a **new ADR 0009** that refines ADR 0005. ADR 0005 is not edited, not even with a dated amendment. |
| 22-Q3 = A | The research evidence is committed with anonymised cards (Card A/B/…). Differences are written as instalment counts and as % of utilisation, each with a named cause. Raw money values appear only in the local terminal and are never committed. |
| 22-Q4 = A | The implementer may switch to the new computation only if every per-card difference on real data fits a cause named here: **renewal**, **reversal**, **removed wrap false positive**, **published-vs-anchor rounding**. Anything unexplained means stop and report, without committing the swap. After the first real-data run Marcus added a fifth cause: **two concurrent purchases with the same raw description, collapsed by the old `description | instalmentTotal` key** (the bug AC4 fixes). |
| — | `getBillSummary` output format does not change: same keys, same meaning. |

## The implied rule (what "done" means in code)

`impliedInstalmentCents(input: InstalmentPlanInput): number` in the new `src/core/instalment-commitment.ts`. It takes the same input as `deriveInstalmentPlans` (`{ rows, bills, openCycle, today }`) and returns positive cents in bill sign.

1. Place the card's rows with the shared placement (below). This is the same identity, the same cycle context and the same offsets (reversals) as `listInstalmentPlans`.
2. Skip every group with `renewal: true` (Q1).
3. For each remaining group: `split = splitOffsets(positions, offsets.rowIds)`. `p` = the **lowest** active position whose `cycleOf(planRow) === openCycle`. No such position contributes 0, because `materialized` covers it, as today.
4. The contribution is `sumPositions(split, p + 1, total, anchorAmount).cents`. That is every position above `p` up to the total, skipping reversed positions. It uses the published row amount where a row exists and the anchor amount (`abs` of the highest position's amount, the same value as `instalmentAmountCents`) where none does.
5. Sum over groups. A null `openCycle` cannot reach this function, because `getBillSummary` returns before deriving figures when the cycle is unknown.

Never use `instalmentsRemaining − 1`: on the materializing card the plan 8..12 has `paid = 0` (positions 1–7 were never cached), which would give 11 000 instead of 4 000.

Manual check against the fixtures (the intake verified these): bulk posting 1..5/10 in one cycle gives 9 000; materializing 8/12 gives 4 000; one-per-bill STUDIO DESK 1/2 gives 2 000; AMAZON 1/10 unbilled gives 9 instalments; a renewed MEMBER PASS gives 0; repeated-plan card 6-1 (1/2, its own purchase instant, earlier purchases completed) gives 1 × 3 945 where today it gives 0. That last one is AC4.

`deriveBillCommitment(partition, utilizationCents, impliedCents)` keeps `futureCents = max(materialized, implied)` and `committed = utilization − future`. Same numbers, one more parameter.

## Module layout

- **edit** `src/core/bill.ts`: add `export function isFutureCycle(billForecastDate: string | null, openCycle: string): boolean`: the `"0001-01"` sentinel, or a forecast after the open cycle. This is the only copy. It moves the existing Stryker-disable comment for the redundant null guard from `instalment-plans.ts:129`. `bill.ts` is the module of cycle rules, imports nothing from instalment code, and both callers can import it with no dependency cycle.
- **new** `src/core/instalment-identity.ts` (~40 lines): `identifyPlans(rows): { groups: readonly IdentifiedGroup[]; notes }`, where `IdentifiedGroup = { group, renewal, renewed }`. It runs the four grouping passes once. Also `perpetualCounterRowIds(rows): ReadonlySet<string>`: ids of rows in groups that are a renewal or are renewed by the next run of the same merchant (ANUIDADE 6..12 | 1..5 → both runs). `instalment-grouping.ts` is already 303 lines (warning), so the facade lives here, not there.
- **edit** `src/core/instalment-grouping.ts`: `SegmentedGroup` gains `renewed: boolean`, set in `segmentsOf` next to `renewal` (`runs[index + 1]` restarts at 1 after this run reached its total). This is three lines, kept beside the rule it mirrors so the two cannot drift.
- **new** `src/core/instalment-placement.ts`: moved out of `instalment-plans.ts`, with their Stryker comments: `CycleContext`, `cycleContext`, `billIsClosed`, `cycleOfRow` (now calling `isFutureCycle`), `PlacedGroup` (+ `renewed`), `positionsOf`, `highestPosition`, `sumPositions`, `FigureSource`, `Money`. One entry point: `placeInstalments(input): { placed, offsets, cycleOf, context, notes }`, which runs `identifyPlans` plus `resolveOffsets`. `instalment-plans.ts` re-exports `FigureSource` as a type, so `src/mcp/tools/instalment-plans-format.ts` stays untouched.
- **edit** `src/core/instalment-plans.ts`: `deriveInstalmentPlans` calls `placeInstalments`. `isFutureRow` and its "until ticket 03 unifies" comment are deleted. It should drop from 332 to about 210 lines. Its output is byte-identical: `tests/core/instalment-plans.test.ts` and `tests/mcp/tools/instalment-plans.test.ts` stay green **without edits** (refactor proof).
- **new** `src/core/instalment-commitment.ts`: `impliedInstalmentCents` (rule above).
- **edit** `src/core/bill-rows.ts`: delete `deriveImpliedCents`, `addToOpenCyclePlans`, `OpenCycleInstalmentPlan`, the `instalment-wrap` import and `wrappedInstalmentRowIds` in `BillRowPartition`. `belongsToFutureCycle` becomes a call to `isFutureCycle`. `deriveBillCommitment` takes `impliedCents`. No grouping is left in the file (AC1).
- **edit** `src/core/recurring-payments.ts`: `candidateRows` keeps an instalment row only when `perpetualCounterRowIds(rows).has(row.id)`. Drop the `instalmentFamily`/`wrappedInstalmentRowIds` import and update the docblock wording ("a counter that restarted at 1 after completing, as plan identity reads it").
- **delete** `src/core/instalment-wrap.ts`, `tests/core/instalment-wrap.test.ts`.
- **edit** `src/mcp/tools/bill-summary-format.ts` (224 lines, stays under 250): `formatDerivedFigures(account, rows, bills, openCycle, today)` calls `impliedInstalmentCents({ rows, bills, openCycle: openCycle.openCycle, today })` and passes the result to `deriveBillCommitment`. **edit** `src/mcp/tools/bill-summary.ts:99`: pass `today`. That is the only change.
- **not touched:** `src/mcp/server.ts`, `tests/mcp/server.test.ts`, `README.md` (no new tool; the existing limitation text still holds), `CHANGELOG.md`, `.github/workflows/**`, `src/storage/**`, `docs/adr/0005-*.md`.

`.dependency-cruiser.js`: everything new is in `src/core/` and imports only core. Check that there is no cycle: `bill.ts` ← `instalment-placement.ts` ← `instalment-plans.ts`/`instalment-commitment.ts`; `instalment-identity.ts` ← `instalment-placement.ts`, `recurring-payments.ts`.

## Design patterns

- **Facade** (`identifyPlans`, `placeInstalments`): three consumers need "the card's plans" and "the card's plans placed on cycles". Without one entry point each consumer would re-run the passes in its own order, and that drift is the bug this ticket removes.
- **Single source of truth / Extract Module** for the cycle predicate and placement: `isFutureCycle` in `bill.ts` replaces the deliberate duplicate in `instalment-plans.ts:124-133`, with a parity test pinning both callers.
- **Pipes and Filters** stays as it is in the identity passes. No new abstraction: `impliedInstalmentCents` is one fold over placed groups.
- No Strategy for "plans vs bill" figures. They differ only in where the count starts (`paid + 1` against `lowest open-cycle position + 1`), which is one argument to `sumPositions`, not a family of algorithms.

## Acceptance tests (write first, red → green)

These test behaviour through public surfaces only. Handler tests drive `handleGetBillSummary` / `handleListInstalmentPlans` / `handleListRecurringPayments` with the existing `readerFixture`/`fakeSource` helpers: real reader, real in-memory SQLite, recording fake bank as the only fake (Pluggy boundary). They assert on the parsed payload. They never assert on calls into code we own, and they expect absent keys rather than `null` (`prune`).

1. **E2E (AC4 + format unchanged): a second purchase from the same merchant, after the first completed, is still owed.** In `tests/mcp/tools/bills.test.ts`, a card whose rows and bills come from `tests/fixtures/repeated-plan-card.ts`: five completed MERCADOLIVRE 1/2..2/2 purchases, each with its own purchase instant, then `repeated-plan-6-1` (1/2, unbilled, open cycle). `getBillSummary` returns `futureInstalments: "39.45"` and `committed` = utilisation − 39.45, where today's code returns `"0.00"`. The payload has exactly the same key set as the existing "loads the card before reading rows…" case (`tests/mcp/tools/bills.test.ts:247`), and that case's expected payload (`committed: "243.00"`, `futureInstalments: "7.00"`) stays green unedited. This is the highest practical e2e for an existing tool. The MCP transport is untouched by this change and already covered by the `getBillSummary` entry in `tests/mcp/server.test.ts`, which is left alone (shared hotspot).
2. **AC2: the bill and the plan list read one identity but count from different places.** Handler test, one card in one `fakeSource`: AMAZON 1/10 at -1 000, unbilled, forecast to the open cycle, plus MEMBER PASS 12/12 on a closed bill and 1/12 in the open cycle (no purchase instants). `listInstalmentPlans` lists AMAZON with `instalmentsRemaining: 10`, `remainingTotal: "100.00"`, and MEMBER PASS with `renewal: true`. `getBillSummary` on the same card returns `futureInstalments: "90.00"`: AMAZON implies 9, the renewal implies nothing (Q1).
3. **Bill figures over the fixture cards: bulk posting, materialization, renewals and reversals.** Table test against `impliedInstalmentCents` plus `deriveBillCommitment` in the new `tests/core/instalment-commitment.test.ts`, each fixture with its own `bills`/`today`/open cycle:
   - bulk-posting card → 9 000 (five rows of one plan in one cycle count once);
   - materializing card → implied 4 000, materialized 4 000, future 4 000;
   - one-per-bill open row → 2 000, and open + sentinel rows → future 2 000, not 4 000;
   - annual-fee card → 0 (renewal);
   - MEMBER PASS 12/12 → 1/12 → 0;
   - CLOUD MUSIC 12/12 then 8/12 → 4 000 (a restart above 1 is a new purchase, not a renewal);
   - a plan with 1/4 in the open cycle and a metadata-bearing credit offsetting 3/4 (built the way `tests/fixtures/reversed-instalment-card.ts` builds its offset) → only positions 2 and 4;
   - a card with no instalments → 0;
   - negative `committed` still reported, not clamped.

   The current `FUTURE_CASES`, bulk, MEMBER PASS and "raw description" cases in `tests/core/bill-rows.test.ts` move here (the last one renamed to the restart-above-1 behaviour). `bill-rows.test.ts` keeps the partition and posted tables.
4. **AC5: one future-cycle answer for both callers.** Parity table in `tests/core/bill-rows.test.ts` over a 3/10 instalment row, open cycle `"2026-08"`, forecasts `"0001-01"`, `"2026-08"` and `"2026-09"`, plus `"2026-07"` and `null`. For each case, "`partitionBillRows` puts it in `futureRows`" equals "`deriveInstalmentPlans` cannot place it (`finalCycleSource: "unknown"`)", and equals `isFutureCycle(forecast, "2026-08")`. Expected: future for the sentinel and 2026-09, open for the rest. The sentinel test at `tests/core/instalment-plans.test.ts:772` stays as is.
5. **Q2: recurring detection reads renewals from plan identity, and the wrap false positive is gone there too.** (a) `tests/mcp/tools/recurring-payments.test.ts:120` (wrapped annual fee kept, LOJA X instalments left out) and `tests/core/recurring-payments.test.ts:318` (FEE 11, 12, 1, 2 → `occurrences: 4`) stay green **unedited**. (b) New core case: two separate "STUDIO DESK" purchases at -2 000, 1/3..3/3 then 1/3..3/3, on monthly dates, each purchase carrying its own purchase instant. `debits` is empty. Under `instalment-wrap.ts` the second purchase was "wrapped" and the six charges came back as one monthly recurrence.

Supporting tests (not ATs, still required):

- `isFutureCycle` boundary table in `tests/core/bill.test.ts`.
- `identifyPlans`/`perpetualCounterRowIds`: three runs 6..12 | 1..12 | 1..5 are all perpetual; 3..7/12 followed by 1..12 is not renewed; only debit rows count.
- **The documented limitation pinned as a characterization test** in `instalment-commitment.test.ts`: STUDIO DESK 1/3..3/3 and then a second 1/3 with **no** purchase instants and only one cached row → implied 0, named "reads a second purchase without purchase instants as a renewal (documented limitation, ADR 0009)". If someone later fixes it, the test tells them to update the ADR with a new record.

## Real-data evidence gate (AC3, Q3, Q4), before the swap is committed

`cata-centavo` has no `sync` command (the intake brief assumed one; only `init`, `doctor`, `serve` exist). The cache fills through the tools' own read-through (`reader.load`).

1. Base reference: a separate detached worktree of `origin/main`, sharing the branch's `node_modules` (package.json is unchanged). Removed when done.
2. A throwaway harness, kept outside the repo. It takes a repo root, imports that checkout's own config, source and reader composition (as `src/bin/main.ts` wires them) with `XDG_CACHE_HOME`, `XDG_DATA_HOME` and `XDG_STATE_HOME` all pointed at a throwaway directory, so the user's real cache and `data.db` are never touched. The real Pluggy credentials come from the env. For every credit card it replicates the bill-summary flow (`reader.load`, `cardRows`, live `getBills`, `identifyOpenCycle`) and prints to the terminal only: utilisation, materialized, implied, future and committed from that checkout. On the branch it also prints, per plan, the old and new contribution in instalment counts with a cause tag. Run base and branch back to back on the same cache, then once more in reverse order, to rule out read-through drift.
3. Every per-card difference must be one of: renewal excluded (Q1), reversal no longer implied, removed wrap false positive (a plan that now counts), published-vs-anchor rounding (cents). Anything else, or a run that cannot happen (no credentials, sync failure), means **stop**: do not commit the swap, and report the unexplained card and plan in counts and causes only.
4. Write `docs/research/2026-12-14-unified-instalment-commitment.md`:
   - method (above, without paths), anonymised cards;
   - per card: plans affected, difference in instalments and in % of utilisation, cause;
   - the Q1 false-positive limitation and whether the real cache shows it (counts only);
   - the recurring-payments differences, if `listRecurringPayments` output changed for a card (counts and causes).
   No money values, no account or item ids, no merchant names beyond fixture-style generic ones. Grep the file for currency symbols and digits with a decimal comma before staging. `docs/research/README.md` catalogs external research only, so it is not touched.

## ADR 0009 (writing-madrs, default template)

`docs/adr/0009-one-instalment-identity-for-bills-plans-and-recurrences.md`, `status: accepted`, date 2026-12-14, decision-makers Marcus Xavier.

- **Context:** the bill summary groups instalments by `description | instalmentTotal` plus a wrap heuristic. `listInstalmentPlans` has its own identity. ADR 0005 moved the wrap rule into `instalment-wrap.ts` "so the bill summary and this tool share it" and accepted its false positive. It says that it **refines ADR 0005** (its Instalments bullet and the matching consequence) and **ADR 0001 §14.3** (how `getBillSummary` derives future instalments). It supersedes neither.
- **Options with their real strongest case and bad consequences:**
  * (chosen) plan identity everywhere, renewals excluded from implied, recurring reads renewal segments;
  * keep the wrap heuristic for recurring only (smaller diff; two identity rules drift, and the wrap false positive stays in one tool);
  * count renewals in implied (AC4 complete; reintroduces a commitment that does not exist, proven against the bank app in `docs/research/2026-07-26-phase-4-open-bill-derivation.md`);
  * refine renewal in `segmentsOf` with an amount or day-of-month check (fewer false positives; a new heuristic with no evidence the case occurs, and it changes `listInstalmentPlans` output).
- **Consequences:**
  * Bad, because the residual false positive (no purchase instant, one cached row) is now shared by all three consumers.
  * Bad, because recurring detection now needs the counter to restart exactly at 1 after reaching its total, so an old "completed then any later counter" case no longer counts.
  * Bad, because `implied` now uses published per-position amounts, so it can differ by cents from the old anchor × count.
  * Good, because there is one identity rule, the bill no longer zeroes a second purchase when purchase instants exist, and reversals stop inflating implied.
- **Confirmation:** the ATs above, the parity test, and the research note.
- **Index:** append one row to `docs/adr/README.md`: `| [0009](…) | One instalment identity for the bill summary, the plan list and recurring payments (refines 0005 and 0001 §14.3) | accepted |`. Append only, leave the 0005 row alone (shared hotspot with sibling PRs, which use 0006–0008).
- Run the ADR and the research prose through `humanizer`. Soft-wrap: one paragraph per line, `*` list markers, no `{placeholders}`.

## Implementation order (TDD)

1. `isFutureCycle` (red: `bill.test.ts` table, then the AT4 parity test) → `bill.ts` → both callers switched. `instalment-plans` tests stay green untouched.
2. Extract `instalment-identity.ts` and `instalment-placement.ts` (pure moves plus `renewed`). Supporting identity tests red → green, and `instalment-plans` tests untouched and green.
3. AT3 red → `instalment-commitment.ts` → green. Keep the old `deriveImpliedCents` alive for now, so the harness can compare both inside the branch as well.
4. **Evidence gate** (above). Stop here if anything is unexplained.
5. Swap: AT1 and AT2 red → `bill-rows.ts` / `bill-summary-format.ts` / `bill-summary.ts` → green. Delete the old functions and `wrappedInstalmentRowIds`.
6. AT5 red → `recurring-payments.ts` on `perpetualCounterRowIds` → green. Delete `instalment-wrap.ts` and its test. AC1 check: `grep -rn "deriveImpliedCents\|addToOpenCyclePlans\|trackInstalmentHistory\|wrappedInstalmentRowIds\|instalment-wrap\|isFutureRow\|belongsToFutureCycle" src tests` prints nothing.
7. Research note, ADR 0009 and its index row, plan copy.
8. Mutation, scoped to new and changed files (not a Finish Line gate):
   `npx stryker run --mutate src/core/bill.ts,src/core/bill-rows.ts,src/core/instalment-identity.ts,src/core/instalment-placement.ts,src/core/instalment-commitment.ts,src/core/instalment-plans.ts,src/core/instalment-grouping.ts,src/core/recurring-payments.ts`, then `node tools/stryker-report-agent.js`. For every survivor in new code, add the missing assertion or a `Stryker disable` comment with a reason (repo pattern). Moved code keeps its existing comments.

## Risks (specific)

- **The swap changes a number the user reads (`committed`).** The gate is Q4: only the named causes are accepted. Rounding and reversal differences are expected and must be stated in the research note.
- **The Q1 residual false positive** (no purchase instant, one cached instalment of the second purchase) still zeroes that purchase's tail. About 90% of card rows lack `purchaseDate`, so how often it happens is unknown. The research note reports whether the real cache shows it. The characterization test keeps it visible.
- **The `listRecurringPayments` output may change at the edges:** the key is now `descriptionNorm`, only debits count, the restart must be exactly at 1, and instant-grouped purchases are never renewals. The research note covers any card where it changed.
- **Moving code across modules moves Stryker comments.** Code that moves without its comments shows up as new survivors. Move each comment with its line.
- **Parallel branches:** #31 may change `isSelfTransfer`'s signature, which is called in `bill-rows.ts`, `bill-summary-format.ts` and `recurring-payments.ts` (all edited here). That is a small textual conflict, and whoever merges second adapts it. #27/#29 do not overlap. The only shared hotspot touched here is the appended row in `docs/adr/README.md`. #23 (later) changing what `description` holds would need the identity's `descriptionNorm` use rechecked.

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket move. Run every step in order without asking.

Reviewer model: default · Base branch: `main` (compare against `origin/main`) · Branch: `feat/22-instalment-grouping` · Ticket: GitHub issue `#22` (MarcusXavierr/cata-centavo, no project board)

Runtime: default `node` (v26). Never `nvm use`. User rule: **tests AND linter run before every commit.**

Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created, modified or deleted. Nothing else. Never touch `.github/workflows/` (the token lacks workflow scope) or `CHANGELOG.md`.

### Basic Package

Run in CI order (`.github/workflows/ci.yml`): typecheck → lint → deps → test.

1. **Tests:** during development, `node --test tests/core/bill.test.ts tests/core/bill-rows.test.ts tests/core/instalment-commitment.test.ts tests/core/instalment-plans.test.ts tests/core/recurring-payments.test.ts tests/mcp/tools/bills.test.ts tests/mcp/tools/instalment-plans.test.ts tests/mcp/tools/recurring-payments.test.ts tests/mcp/server.test.ts`. The gate is the full suite, as CI runs it: `set -o pipefail; npm test 2>&1 | tee 22-test-output.txt && grep -qE "^(#|ℹ) tests [1-9]" 22-test-output.txt` (the output file lives outside the repo). All pass. The baseline is 1072 passing; the count moves with the deleted wrap tests and the new ones, so explain any drop.
2. **Lint / format:** `npm run lint` (CI's exact step). The complexity ceiling is an error. Fix `max-lines` 250 warnings in new files by splitting; the only accepted existing warning is `instalment-grouping.ts`, already over. CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps`. Neither narrows: `tsc` needs the whole program, and dependency-cruiser needs the whole graph for orphans, cycles and the `core-imports-*` rules. Fix every error in code, never with ignores or baselines. Not in the package: `npm run build` and the `floor` job (build steps); `npm run coverage` (a report); `npm run mutation` (scoped run in implementation step 8).

If 2 or 3 modified a file, run 1 again.

### Review and ship

Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm three things: the problem is real, it comes from this branch, and the fix respects the project's rules (CLAUDE.md, ADRs 0001/0005/0009, the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread.

4. **Implementation review:** stage the changed files by name (never `git add -A`/`.`), including the deletions (`git rm src/core/instalment-wrap.ts tests/core/instalment-wrap.test.ts`). Run `flagrare:implementation-review` on the default model. Also check the committed docs: no local paths, no money values and no harness notes. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commits** (Basic Package green before each):
   - `docs: plan the unified instalment grouping`: only `docs/plans/2026-12-14-instalment-grouping-plan.md`.
   - `feat: derive the bill's implied instalments from plan identity`: everything else (code, tests, deletions, ADR 0009 + index row, research note). The body is 2–4 lines: renewals excluded, wrap heuristic removed in favour of renewal segments, evidence in `docs/research/2026-12-14-unified-instalment-commitment.md`, then `Closes #22`.
5. **Bug review:** follow `reviewer-brief.md` in the `plan-finish-line` skill directory (`skill_view(name="plan-finish-line", file_path="reviewer-brief.md")`) on the default model. The input is `git diff origin/main...HEAD` only, not the plan or ticket, split into file groups per the brief's size table.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** push with `git push -u fork HEAD`. Open with `flagrare:open-pr` as a cross-repo PR, the same as wave 1 (see `gh pr view 32 --repo MarcusXavierr/cata-centavo`): `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:feat/22-instalment-grouping --body-file <file>`. The body contains `Closes #22`, the evidence summary (counts and causes only), the Q1 residual limitation, ADR 0009, and the #31 `isSelfTransfer` conflict note.
9. **Ticket:** the PR body contains `Closes #22`. There is no project-board step: the token cannot move cards, and Marcus moves them.

Final report: PR URL, `Closes #22` linked, the evidence-gate outcome per card (causes only), each review finding applied or rejected with its reason, and every `N/A` and fallback (reviewer model).
