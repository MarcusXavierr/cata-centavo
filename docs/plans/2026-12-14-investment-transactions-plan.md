# listInvestmentTransactions tool implementation plan (#29)

**Goal:** Add a `listInvestmentTransactions` MCP tool. It answers "how much did I put into CDBs this year?" and "how much income tax was withheld on my redemptions?" from the movements Pluggy reports per investment position. It also names the positions the bank sends no history for, so the agent never reads "R$ 0 in stocks" as a fact.

**Architecture:** It follows the `getLoans` flow (#28) end to end:

- **Core:** the domain types `InvestmentMovement` and `InvestmentHistory` in `src/core/investment-movement.ts`. The collector, range/type filter, sort, totals and no-history list go in `src/core/investment-history.ts`.
- **Contract:** `Bank.getInvestmentHistory(connectionId)` in `src/core/contracts.ts`. It returns every position on the connection, **withdrawn ones included**, each with its full movement history. `getInvestments` does not change.
- **Pluggy layer:** `/items` and the raw `/investments` walk run in parallel, then one `walkOffsetPages` per position over `GET /investments/{id}/transactions`, all in parallel behind the transport's existing rate limiter. The walker learns to pick `?` or `&` from the path.
- **Mapping:** a new `src/pluggy/investment-transaction-wire.ts` (because `wire.ts` is already 266 lines) and `src/pluggy/investment-transaction-mapper.ts`.
- **Tool:** `src/mcp/tools/investment-transactions.ts` (+ `investment-transactions-format.ts`) filters, sorts, totals and pages through a new keyset cursor `src/mcp/investment-movement-cursor.ts`.

**Tech stack:** Node 26 (default `node`), native TS stripping, Zod, MCP SDK, `node:test`, integer cents.

**Constraints:**

- Never call the real Pluggy API. Fixtures are synthetic with the real key names (public repo). No raw personal values, no local machine paths in anything committed.
- No new dependencies. Money never passes through a JS `number` outside `toCents`. No `enum`, `.ts` imports, `if` over the ternary, docblocks not comments.
- An unknown wire enum value is a parse failure. No defensive code without evidence.
- `textResult`/`prune` strip null keys: tests expect **absent** keys, never `null`.
- The transaction summary tool is `summarizeTransactions`. Never reintroduce its old name anywhere.
- TDD with table tests. English everywhere. CHANGELOG.md untouched. Nothing under `.github/workflows/`.

---

## Decisions (final, from Marcus)

| # | Decision |
|---|---|
| Q1 | **A.** A new `Bank.getInvestmentHistory` over the raw `/investments` list, with withdrawn (`TOTAL_WITHDRAWAL`) positions included. `getInvestments` is unchanged. **ADR 0007** records this departure from ADR 0001's liquidated-position rule (§16.1, line ~996) for this tool. It is a new record; ADR 0001 is not edited. |
| Q2 | **A.** Closed union `buy \| sell \| tax \| transfer`. An unknown or null wire `type` is a `ResponseShapeError`, so that connection shows as unavailable. No interest/amortization. |
| Q3 | **A.** Input `{ connectionId?, from?, to?, type?, limit 1..100 default 100, cursor? }`. Movements sorted by date desc. Totals per currency × type over the **whole filtered set**, plus `totalMovements`, `hasMore`, `nextCursor`. Tool name `listInvestmentTransactions`. |
| Q4 | **A.** The "no history from the bank" list holds the positions whose **whole** history is empty, regardless of filter, held and withdrawn (`withdrawn: true`). A failed per-position request makes its connection unavailable. |
| Q5 | **A.** Totals per (currency, type): `count`, `gross`, `incomeTax`, `iof`, and `net` only when every row reports it, otherwise `netMissing: n`. Missing fees count as 0. `net` is never derived. |

**Intake findings this plan respects** (the intake brief and the shape probe of 2026-12-13):

- `walkOffsetPages` appends `&pageSize…`, so `/investments/{id}/transactions` needs a `?`. Fixed in the walker.
- Rows carry **no `investmentId`**: the position id comes from the request path.
- `iof` is `0`, not null, on 33 rows; `incomeTax` is `0` on 2. A fee is emitted per row only when it is non-null **and** non-zero.
- `netAmount` is null on 4 BUY rows, `expenses` null on 1 of them.
- `amount` is never negative; direction comes from `type`. `amount` = gross, `netAmount` = net.
- `date` is `T00:00:00Z` or `T03:00:00Z`; `utcDayOf` gives the calendar day for both. `tradeDate` is not exposed.
- `description` is a string on a few BUYs, null elsewhere; passed through when present.
- Range filtering is local, after fetching the full history (`totalPages = 1` everywhere), so the no-history check always sees the whole history.

### Calls this plan makes on its own (inside Marcus's decisions, flagged for review)

1. **"Withdrawn" means exactly what `getInvestments` hides:** `status === "TOTAL_WITHDRAWAL" && balance === 0 && amount === 0`. The existing private `isFullyWithdrawn` in `mapper.ts` is exported and reused, so both tools share one definition. A `TOTAL_WITHDRAWAL` row with a non-zero balance appears in `getInvestments` and here without the flag.
2. **Movement currency** is the position's `currencyCode`. Rows carry no currency.
3. **Sort keyset:** `date` desc, then `positionId` asc, then movement `id` asc. The cursor carries `(date, positionId, id)` plus a sha256 fingerprint of `{ connectionId, from, to, type }`, the same scheme as `investment-cursor.ts`.
4. **`from > to`** is invalid input (`isError`), like `validateRange` in `transaction-input.ts`. Dates use the same `YYYY-MM-DD` regex. Both bounds inclusive, each optional (open-ended).
5. **Totals order:** currency asc, then type in union order `buy, sell, tax, transfer`. Groups with zero movements are not emitted.
6. **Response field names:** `{ movements, totals, totalMovements, hasMore, nextCursor, noHistoryFromBank, unavailable }`. The list name says "no history from the bank" literally (AC3). `nextCursor` is absent (pruned) when there is no next page.
7. **Movement row:** `{ id, date, type, gross, net?, incomeTax?, iof?, description?, currency, positionId, positionName, positionType, subtype?, connectionId, institution }`. Money through `toDecimal`.
8. **No-history entry:** `{ positionId, name, type, subtype?, connectionId, institution, withdrawn? }`. `withdrawn: true` only on withdrawn positions, absent otherwise. Sorted by connectionId, name, positionId.
9. **Fan-out:** the per-position walks for one connection run in parallel (`Promise.all`); the transport's limiter (360/min) does the queuing. No extra concurrency cap, because there is no evidence one is needed (about 65 requests per call on the author's wallet).
10. **Wire nullability** follows the #28 rule: fields null in at least one probe row are `.nullable()` (`netAmount`, `description`, `expenses`, `expenses.incomeTax`, `expenses.iof`); fields present on every row are required (`id`, `date`, `amount`). `type` is `z.string().nullable()` so the mapper can reject null and unknown values with a named message. Other expense keys are not declared; zod strips them.
11. **Design doc date** `2026-12-14` (the day the work is done), not the brief's 12-13.

---

## Acceptance tests

Read `testing-philosophy` before writing these. Every AT drives the public surface: the MCP tool (`handleListInvestmentTransactions` or the assembled server) fed by the **real Pluggy client** (`createPluggyClient`) over `tests/fakes/fake-fetch.ts`. Only the network is faked. No assertion touches walker internals, mapper calls or spy counts.

**Harness.** New `tests/fakes/pluggy-investments.ts`, mirroring `tests/fakes/pluggy-loans.ts`. It builds an `ok: true` Source over `createPluggyClient` + `toFailure`. Its network map is per connection: the `/investments?itemId=` rows, and per position id either a list of wire movements or an HTTP status. It exports `investmentTransactionRequests(fetch)` (paths + query of the `/investments/{id}/transactions` calls). Synthetic fixture `tests/fixtures/investment-history.json` holds:

- **held CDB** with a BUY (net present, `iof: 0`, `incomeTax: null`) and a SELL inside the year (gross 1000.00, net 948.50, incomeTax 51.50, iof 0);
- **withdrawn CDB** (`TOTAL_WITHDRAWAL`, balance 0, amount 0) with a BUY and a SELL carrying both `incomeTax` and a non-zero `iof`;
- **held fund** with one BUY whose `netAmount` and `expenses` are null, and a `T03:00:00Z` date;
- **held stock** with no movements;
- **withdrawn treasury bond** with no movements.

Values are invented and round, ids are `00000000-0000-4000-8000-00000000000N`, key names and null patterns are the probe's.

```gherkin
Scenario: AT1 (e2e, critical path) A CDB redemption shows gross, net and income tax, and an empty stock is named, not zeroed
  Given the assembled MCP server (createServer + in-memory MCP client) is backed by the real Pluggy client
    And a fake network serves the synthetic investment-history fixture for conn-1
  When the client calls listInvestmentTransactions with no arguments
  Then one /investments/<id>/transactions?pageSize=500&page=1 request is sent per position, the withdrawn ones included
    And the held CDB's SELL comes back as { type: "sell", gross: "1000.00", net: "948.50", incomeTax: "51.50", date: "YYYY-MM-DD", positionName, connectionId, institution } with no iof key (iof was 0)
    And the withdrawn CDB's SELL is listed too, with its incomeTax and iof
    And noHistoryFromBank names the stock (no withdrawn key) and the treasury bond with withdrawn: true
    And neither empty position appears in totals or contributes a zero row
    And movements are ordered by date desc, totalMovements equals the movement count, hasMore is false, nextCursor is absent, unavailable is []

Scenario: AT2 Totals per type over a range equal the sum of the listed movements, across pages
  Given the fixture plus enough extra SELLs on conn-1 that a from/to range selects more than one page at limit 2
  When the agent calls with { from, to, limit: 2 } and follows nextCursor to the end
  Then the union of all pages has no duplicates and equals the movements whose date is within [from, to], both bounds inclusive
    And for each (currency, type) total, count/gross/incomeTax/iof equal the sums over the listed movements of that group (an absent fee counting as 0), and every page reports the same totals and totalMovements
    And the sell total carries net equal to the sum of the listed nets
    And the buy total, which includes the fund BUY with a null netAmount, has no net key and netMissing: 1
    And with { type: "sell" } only sell movements and only the sell total come back
    And the fund BUY dated T03:00:00Z lands on its calendar day (in range when from equals that day)

Scenario: AT3 The no-history list ignores the filter, and a real zero is not "no history"
  Given the fixture
  When the agent filters with a range that contains none of the held CDB's movements
  Then the held CDB is absent from both movements and noHistoryFromBank (its zero is real)
    And noHistoryFromBank still lists exactly the stock and the withdrawn treasury bond (withdrawn: true)
  And getInvestments on the same network still hides both withdrawn positions (its contract is unchanged)

Scenario: AT4 Unknown types and failing positions make the connection unavailable, not wrong
  Given conn-2 serves the clean fixture and conn-1 serves, in a table, one of:
    | a movement with type "INTEREST"                         |
    | a movement with type null                               |
    | a 500 on one position's /transactions request           |
  When the agent calls listInvestmentTransactions
  Then conn-1 is listed in unavailable with the kind toFailure assigns ("bad-response" for the first two), with no movements or no-history entries from conn-1
    And conn-2's movements, totals and no-history list are still returned
  And when every selected connection fails, the tool returns isError content saying no investment history could be collected

Scenario: AT5 Every input reaches the result, and bad input is refused before any provider call
  Given conn-1 and conn-2 configured
  Then { connectionId: "conn-2" } sends /investments and /transactions requests for conn-2 only
    And an unconfigured connectionId returns isError and sends no request
    And from > to, a malformed date, limit 0 or 101, and an unknown type each return isError and send no request
    And a cursor from a { type: "sell" } call reused with { type: "buy" } (or another range or connection) returns isError "cursor does not match this filter"; a non-base64 cursor returns isError
    And the default limit is 100 (101 movements → 100 rows, hasMore true)
```

AT1 is the e2e floor: for an MCP server, the assembled server over the MCP protocol with the real adapter and only the network faked. It goes in `tests/mcp/server.test.ts` next to `invokes getLoans through the assembled server and the real Pluggy client`. AT2–AT5 are integration tests in `tests/mcp/tools/investment-transactions.test.ts`, as table tests where the scenario is a table.

**Supporting (non-AT) tests, also written first:**

- `tests/core/investment-history.test.ts` (pure logic, tables):
  - `collectInvestmentHistory`: rejected → unavailable, empty → healthy, partial success survives.
  - `filterMovements`: inclusive bounds, open ends, type filter.
  - `compareMovements`: date desc, positionId, id.
  - `summarizeMovements`: per (currency, type) order, `net` only when all rows report it, `netMissing` count, absent fees as 0.
  - `positionsWithoutHistory`: only whole-history-empty positions, withdrawn flag carried, sort order.
- `tests/mcp/investment-movement-cursor.test.ts`, mirroring `tests/mcp/investment-cursor.test.ts`: round trip, fingerprint mismatch per filter field, malformed payloads (non-string fields, bad base64, arrays).
- `tests/pluggy/client.test.ts`, through `client.getInvestmentHistory`:
  - the path separator: `/investments/<id>/transactions?pageSize=500&page=1`, while `/investments?itemId=…&pageSize=500&page=1` and `/loans?itemId=…&pageSize=500&page=1` stay byte-identical (existing tests must stay green untouched);
  - multi-page history per position walked to `totalPages`, duplicate movement id rejected;
  - failure attribution: `investment transactions <positionId>` in the message;
  - withdrawn positions present with `withdrawn: true`; `getInvestments` still drops them.
- `tests/pluggy/investment-transaction-mapper.test.ts`: only what the ATs cannot reach cheaply: the type table (`BUY/SELL/TAX/TRANSFER` → union, `INTEREST`/`null` → `ResponseShapeError` naming the value), the zero-fee table (`0`/`null`/positive), an invalid date.
- `tests/pluggy/wire.test.ts` (or a new `investment-transaction-wire.test.ts`): the fixture rows parse; a row missing `amount` fails.

---

## Design patterns

- **Adapter (anti-corruption layer).** `investment-transaction-mapper.ts` is the only place that knows Pluggy's movement vocabulary: upper-case types, zero-means-no-fee, `amount` as gross, the position id coming from the path. Core and MCP see only `InvestmentMovement`/`InvestmentHistory`. Same boundary as `loan-mapper.ts`.
- **Generic page walker, reused (Extract Function, no GoF pattern).** `walkOffsetPages` already holds the algorithm; the only change is the query separator, chosen with an `if` on `path.includes("?")`. No new abstraction.
- **Composite fetch per connection (plain function, no pattern).** `createInvestmentHistoryWalker(get)` in `client.ts` composes item + positions + N history walks into one `Bank` method, so core keeps one failure model per connection (Q4) and orchestrates nothing per position.
- **Keyset cursor with filter fingerprint**, mirroring `investment-cursor.ts`: totals over the whole filtered set stay stable across pages, and a cursor cannot be replayed against another filter.

---

## Tasks

Each task is red → green → refactor. Write the listed tests first, watch them fail for the right reason, then implement.

### Task 0: ADR, design doc, fixture

1. **`docs/adr/0007-investment-history-includes-withdrawn-positions.md`** (pre-assigned number; never another). Title: "Investment history walks withdrawn positions too (refines ADR 0001 §16.1's liquidated-investment filter for listInvestmentTransactions)". Use the full MADR template; soft-wrapped prose, `*` lists, no placeholders.
   - **Context:** ADR 0001 §16.1 hides fully withdrawn positions (three-way `AND`). The probe (counts only, no values) shows 10 of 27 CDBs with history are fully withdrawn and carry a large share of the SELL/income-tax rows.
   - **Drivers:** answer the redemption/IR question with what the bank reported; don't change `getInvestments`; one failure model; no defensive code.
   - **Options:** (A) new `Bank.getInvestmentHistory` over raw `/investments`, withdrawn included, flagged; (B) reuse `getInvestments` + per-position transactions, which silently loses every fully redeemed CDB's redemptions, the precise-looking wrong answer the issue warns about; (C) an `includeWithdrawn` flag on `getInvestments`, which changes a working contract and mapper and makes core orchestrate N calls per connection.
   - **Outcome:** A, with the rules inside it: "withdrawn" is the same three-way predicate; withdrawn positions with empty history appear in `noHistoryFromBank` with `withdrawn: true`; the nested deprecated `transactions[]` stays unused (the dedicated endpoint is used); closed type union, unknown/null type → connection unavailable (Q2, rejected: `interest`/`amortization` mapping, `other` bucket); `net` total only when every row reports it (Q5, rejected: partial sum, derived `gross - fees`).
   - **Consequences**, bad ones included: withdrawn empty positions add noise; one odd row or one failed position costs the connection's whole history; each call costs 1 request per position (rate-limit pressure); the BUY `net` total usually disappears; `getInvestments` and this tool now disagree on which positions exist, by design.
   - **Confirmation:** AT1/AT3 and the client tests above.
   - `docs/adr/README.md`: append **one row** for 0007 at the end of the table (status `accepted`). Do not touch ADR 0001 or its row.
2. **`docs/plans/2026-12-14-investment-transactions-design.md`:** Purpose; Public tool (input/output shape, field list, omission rules, sort, totals semantics); Domain boundary; Provider handling (the probe findings above, as counts and kinds only); Request cost (1 + 1 + positions per connection; limiter); Failure behaviour; Non-goals (no interest/amortization, no `tradeDate`, no `quantity`/`value`, no other expense keys, no cache, no per-position partial failure); Risks. This plan is committed alongside it.
3. **Fixture** `tests/fixtures/investment-history.json` and the harness `tests/fakes/pluggy-investments.ts` described under Acceptance tests.

### Task 1: Core domain, contract and collector

- New `src/core/investment-movement.ts`:
  - `INVESTMENT_MOVEMENT_TYPES` as a const object (`buy, sell, tax, transfer`) and the derived `InvestmentMovementType` union, plus an ordered list for totals.
  - `InvestmentMovement` (readonly): `id`, `date` (YYYY-MM-DD), `type`, `grossCents`, `netCents: number | null`, `incomeTaxCents: number | null`, `iofCents: number | null`, `description: string | null`.
  - `InvestmentHistory` (readonly): `id`, `connectionId`, `institution`, `name`, `type`, `subtype: string | null`, `currency`, `withdrawn: boolean`, `movements: readonly InvestmentMovement[]`.
- New `src/core/investment-history.ts`: `collectInvestmentHistory(bank, connectionIds, toFailure)` (`Promise.allSettled`, mirroring `collectLoans`), `filterMovements`, `compareMovements`, `summarizeMovements`, `positionsWithoutHistory`. If it nears 250 lines, move `summarizeMovements` to `src/core/investment-movement-totals.ts`. Each function ≤ complexity 6, ≤ 50 lines.
- `src/core/contracts.ts`: add `getInvestmentHistory(connectionId: string): Promise<readonly InvestmentHistory[]>` **at the end** of `Bank`, with a docblock ("every position, fully withdrawn ones included, with its whole movement history").
- Every `Bank` implementer compiles: `tests/fakes/fake-bank.ts` (an `investmentHistory` option, method records `investment-history:<id>`, honours `unreachable`, `investmentHistory(id, overrides)` builder next to `loanContract()`), `tests/fakes/fake-source.ts` (add to the Pick and forward), any inline `Bank` in tests (`grep -rn "getLoans:" tests`), and `src/pluggy/client.ts` (stub until Task 3, or same cycle).

### Task 2: Wire schema and mapper

- **`src/pluggy/investment-transaction-wire.ts` (new)** with a docblock pointing to the probe's facts: `INVESTMENT_TRANSACTION = z.object({ id: z.string().min(1), type: z.string().nullable(), date: z.string(), amount: z.number(), netAmount: z.number().nullable(), description: z.string().nullable(), expenses: z.object({ incomeTax: z.number().nullable(), iof: z.number().nullable() }).nullable() })` and `INVESTMENT_TRANSACTION_PAGE` (same envelope shape as `INVESTMENT_PAGE`).
- **`src/pluggy/investment-transaction-mapper.ts` (new):**
  - `toInvestmentMovement(row): InvestmentMovement`: `type` via `toMovementType` (`BUY/SELL/TAX/TRANSFER`, else `ResponseShapeError("Pluggy returned an unrecognised investment transaction type: <value>")`, null included); `date` via `utcDayOf(row.date, "investment transaction date")`; money via `toCents`; `netCents` null when `netAmount` is null; each fee via a `feeCents` helper that returns null for null **or** zero.
  - `toInvestmentHistory(position: WireInvestment, connection, movements): InvestmentHistory`, with `withdrawn: isFullyWithdrawn(position)`.
- `src/pluggy/mapper.ts`: export `isFullyWithdrawn` (docblock); behaviour unchanged.

### Task 3: Walker separator and the history walker

- **`src/pluggy/offset-pages.ts`:** choose the separator with an `if` (`&` when `path` contains `?`, else `?`); update the docblock (`path` may carry a base query). Existing investment/loan request paths stay byte-identical.
- **`src/pluggy/client.ts`:** `createInvestmentHistoryWalker(get): Bank["getInvestmentHistory"]`: `Promise.all([get(item), walkOffsetPages(get, "/investments?itemId=…", INVESTMENT_PAGE, "investments <id>")])` (item first, like the others), then `Promise.all(rows.map(row => walkOffsetPages(get, "/investments/<encoded id>/transactions", INVESTMENT_TRANSACTION_PAGE, "investment transactions <id>")))`, then `toInvestmentHistory`. Wire `getInvestmentHistory`. `client.ts` is 210 lines; if the walker pushes it past ~240, move the three offset-paged walker factories to `src/pluggy/offset-walkers.ts`.
- Tests: the client cases under Supporting tests.
- **Mutation (scoped):** `npx stryker run --mutate src/pluggy/offset-pages.ts,src/pluggy/investment-transaction-mapper.ts,src/pluggy/investment-transaction-wire.ts,src/pluggy/client.ts,src/pluggy/mapper.ts,src/core/investment-movement.ts,src/core/investment-history.ts` (plus `investment-movement-totals.ts` if split). Read survivors in the new code, add the missing assertion or suppress each with `// Stryker disable next-line <Mutator>: why`. Not a Finish Line gate.

### Task 4: Cursor and the MCP tool

- **`src/mcp/investment-movement-cursor.ts` (new):** `encodeCursor`/`decodeCursor` over `{ d: date, p: positionId, i: id, f: fingerprint }`, fingerprint = sha256 of `{ connectionId, from, to, type }` (nulls for absent). Same failure messages as `investment-cursor.ts`.
- **`src/mcp/tools/investment-transactions.ts` (new):** exports `LIST_INVESTMENT_TRANSACTIONS_DESCRIPTION`, `registerListInvestmentTransactions`, `handleListInvestmentTransactions(deps, input)`.
  - Input: `z.object({ connectionId: z.string().min(1).optional(), from: dateInput.optional(), to: dateInput.optional(), type: z.enum(["buy","sell","tax","transfer"]).optional(), limit: z.number().int().min(1).max(100).default(100), cursor: z.string().min(1).optional() })` with a refinement rejecting `from > to`.
  - Flow: validate → configuration problems → unknown connectionId (isError, before any provider call) → decode cursor → `collectInvestmentHistory` → all selected failed → isError ("All selected connections were unavailable; no investment history could be collected.") → flatten movements with their position, filter, sort, total, page after cursor, format.
  - Logging like `getInvestments` (started/finished, durationMs, counts).
- **`src/mcp/tools/investment-transactions-format.ts` (new):** `formatMovement`, `formatTotal` (`net` only when `netMissing === 0`, `netMissing` only when > 0), `formatNoHistory`; output run through `prune`.
- **Description** (three-part template):
  - One line: lists investment movements (contributions, redemptions, tax withheld, transfers) across connections, with totals per currency and type.
  - Use this tool when: how much went into or came out of investments over a period; income tax or IOF withheld on redemptions; the history behind a position.
  - Returns: up to `limit` movements, newest first; amounts are positive decimal strings and the direction comes from `type`; `gross` is the movement amount, `net` what reached the account, absent when the bank did not report it; totals cover every movement the filter selects, not just the page, with `net` only when every movement in the group reported it (else `netMissing`); `noHistoryFromBank` lists positions the bank reports no movements for at all (stocks and treasury bonds usually), which means unknown, not zero; Pluggy reports no interest or amortization movements; fully withdrawn positions are included; unavailable connections are listed.
- **`src/mcp/server.ts`:** one import line and `registerListInvestmentTransactions` right after `registerGetLoans` in `REGISTRARS`. Nothing else.
- **`tests/mcp/server.test.ts`:** add `"listInvestmentTransactions"` after `"getLoans"` in the name list, and add AT1. Nothing else.
- Tests: AT2–AT5 in `tests/mcp/tools/investment-transactions.test.ts`; cursor tests.

### Task 5: README

- **Tools → Investments:** append one line after `getInvestments`: "`listInvestmentTransactions`: contributions, redemptions and tax withheld on your investments, with totals per type and the positions the bank sends no history for."
- **What it cannot see:** edit only the investment bullet's first sentence, so it no longer says positions tell "nothing about how it got there". Point to `listInvestmentTransactions` for movements, and say that Pluggy sends no history for stocks and treasury bonds, which come back named as having no history from the bank rather than as zero. Leave the rest of the bullet and every other bullet alone (siblings edit them). Run the prose through `humanizer`.
- **CHANGELOG:** not touched.

---

## Risks (specific to this change)

1. **Request cost.** One call is 2 + positions requests per connection (~65 on the author's wallet). Back-to-back calls queue behind the 360/min limiter; a large broker account could make one call slow. No cache by design; the design doc says so.
2. **One row, whole connection.** An unseen `type` (or a null one) or one failing position hides every movement on that connection until a fix ships. Visible (`unavailable`), never silent.
3. **Schema from one wallet.** Fields made required from the probe (`amount`, `date`) may be absent at other institutions → `bad-response` for that connection.
4. **Two tools disagree on positions by design.** `getInvestments` hides fully withdrawn positions; this tool lists them. ADR 0007 and the description carry the reason.
5. **Merge conflicts** with #22/#27/#31 in `src/mcp/server.ts`, `tests/mcp/server.test.ts`, `README.md`, `docs/adr/README.md`, and with #31 in `contracts.ts`/`client.ts`/fakes. All edits are append-style; resolve by keeping both sides.

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket move. Run every step in order without asking.

Base branch: `main` (compare against `origin/main`) · Branch: `feat/29-investment-transactions` · Ticket: GitHub issue `#29` (MarcusXavierr/cata-centavo, no project board)

Runtime: default `node` (v26.x). Never call the real Pluggy API.

Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created or modified. Nothing else. Never touch `.github/workflows/`.

### Basic Package

User rule: **tests AND linter run before every commit**, in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

1. **Tests:** during development, `node --test tests/core/investment-history.test.ts tests/mcp/investment-movement-cursor.test.ts tests/mcp/tools/investment-transactions.test.ts tests/mcp/tools/investments.test.ts tests/mcp/server.test.ts tests/pluggy/client.test.ts tests/pluggy/investment-transaction-mapper.test.ts tests/pluggy/wire.test.ts`. The gate is the full suite: `npm test`. All pass, with a test count above zero that exceeds the 1072 baseline.
2. **Lint / format:** `npm run lint` (CI's exact step; it covers the changed files). Errors fail, including `local/complexity-ceiling`. Read warnings in changed files and fix them where cheap (max-lines 250: split files near the limit; 50 lines/function; no ternary). CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps`. Neither narrows (`tsc` needs the whole program; dependency-cruiser's orphan and layer rules need the whole graph). Fix every error in the changed files; never add ignores or baselines.

If 2 or 3 modified a file, run 1 again.

Not in the package: `npm run build` and the `floor` job (build steps), `npm run coverage` (a report), mutation (on demand, scoped, in Task 3: `npx stryker run --mutate <new/changed src files>`).

### Review and ship

Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm the problem is real, comes from this branch, and that the fix respects the project's rules (CLAUDE.md, ADR 0001, ADR 0007, the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread.

Before staging docs: grep the changed docs and README for local machine paths and tooling notes, and rewrite any hit generically (the repo is public). Also confirm no raw personal financial values: fixtures and docs carry only invented round numbers and probe counts. A grep for the summary tool's old name over `src`, `tests`, these docs and `README.md` must find no new occurrence.

4. **Implementation review:** stage the changed files by name (never `git add -A`/`.`), then run `flagrare:implementation-review`. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit:** two commits, each preceded by the green Basic Package.
   - `docs: record the investment history decision, design and plan`, with `docs/adr/0007-investment-history-includes-withdrawn-positions.md`, `docs/adr/README.md`, `docs/plans/2026-12-14-investment-transactions-design.md`, `docs/plans/2026-12-14-investment-transactions-plan.md`.
   - `feat: add listInvestmentTransactions for contributions, redemptions and tax withheld`, with everything else. Body: the walker separator change (existing paths unchanged), withdrawn positions included per ADR 0007, and `Closes #29`.
5. **Bug review:** follow `reviewer-brief.md` in the `plan-finish-line` skill directory. Do not use the plan or ticket as input, as the brief requires. Run it over `git diff origin/main...HEAD`, split into file groups per the brief's size table.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** push to the fork, then open a cross-repo PR with `flagrare:open-pr` (same shape as PRs #32–#34; see `gh pr view 32 --repo MarcusXavierr/cata-centavo`).
   - `git push -u fork HEAD` (remote `fork` = `https://github.com/marcusxavier-scrumlaunch/cata-centavo.git`).
   - `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:feat/29-investment-transactions --body-file <file>`.
   - The body contains `Closes #29`, and mentions: ADR 0007 (and that it never edits ADR 0001); the request cost per call; the parallel branches #22/#27/#31 and their additive conflict points (merge #29 before #31 if possible).
   - If the push is refused, stop after the local commits, save the PR body to a file and report the exact commands.
9. **Ticket:** the PR body contains `Closes #29`. There is no project-board step (Marcus moves cards).

Final report: PR URL, ticket status (`Closes #29` linked), each finding applied or rejected with its reason, every `N/A`.
