# getLoans tool implementation plan (#28)

**Goal:** Add a `getLoans` MCP tool that lists the loan, financing and overdraft contracts Pluggy returns from `GET /loans`, so an agent can answer "how much do I owe and when is the next payment?".

**Architecture:** It follows the investments flow end to end:

- **Core:** a domain type `LoanContract` in `src/core/loan.ts`, and a collector plus settle/sort/summary functions in `src/core/loans.ts`.
- **Contract:** `Bank.getLoans(connectionId)` in `src/core/contracts.ts`.
- **Pluggy layer:** a strictly validated offset page walk. The walk is extracted into a generic `walkOffsetPages` (`src/pluggy/offset-pages.ts`). `getInvestments` moves onto it, and #29 will reuse it.
- **Mapping:** a dedicated `src/pluggy/loan-mapper.ts` translates the wire shape into the domain type, in integer cents and percentage strings.
- **Tool:** `src/mcp/tools/loans.ts` filters out settled contracts, sorts, totals by currency and reports unavailable connections.

**Tech stack:** Node 26 (default `node`, v26.x; the user's call, overriding `.nvmrc`/CLAUDE.md's `nvm use`), native TS stripping, Zod, MCP SDK, `node:test`, integer cents.

**Constraints:**

- Never call the real Pluggy API. Fixtures are synthetic with the real key names (public repo).
- No new dependencies.
- Money never passes through a JS `number`.
- `prune` strips only null/undefined.
- No `enum`; use `.ts` imports.
- An unknown wire enum is a parse failure.
- No defensive code without evidence.
- `pageSize=500` to `totalPages`.
- TDD with table tests.
- English everywhere.

**Repo convention for these documents:** feature design/plan pairs live in `docs/plans/YYYY-MM-DD-<topic>-{design,plan}.md` and are committed with the feature (for example `610ce5a docs: record the investment portfolio design, plan and API probe`). So the implementer copies this file to `docs/plans/2026-12-13-get-loans-plan.md` and writes `docs/plans/2026-12-13-get-loans-design.md` (Task 0). Both get committed in their own `docs:` commit on this branch, ahead of the feature commit.

---

## Decisions (final, from the user)

| # | Decision |
|---|---|
| Q1 | **Shared walker.** Extract `walkOffsetPages(get, path, schema, describe)` into `src/pluggy/offset-pages.ts`. It validates `page`/`total`/`totalPages` and rejects duplicate ids. `createInvestmentWalker` is migrated to it, and `getLoans` uses it. #29 will reuse it. |
| Q2 | **Use the shape probe; do not project dates.** The shape probe of a real `/loans` response is in (key names only; no values are recorded here). **No field carries the next instalment due date**, so the fallback (option C) applies: report the contract `dueDate` as `contractDueDate` plus `nextInstallmentAmount`, **omit the next due date, never project one**. |
| Q3 | **Settled rule.** A contract is settled when `contractOutstandingBalance === 0` and `dueInstallments === 0` and `pastDueInstallments === 0`. A `null` balance is never settled. The unused overdraft is therefore hidden by default. |
| Q4 | **Kind mapping.** `kind` is the closed union `loan \| financing \| invoiceFinancing \| overdraft`. It is `overdraft` when `type === "CHEQUE_ESPECIAL"` or `kind === "UNARRANGED_ACCOUNT_OVERDRAFT"`; otherwise it follows `kind`. An unknown `kind` is a `ResponseShapeError`, so that connection is reported as unavailable. The raw `type` is exposed as `productType`. |
| Q5 | **Rates.** `cetAnnualPercent` is a percent string (`"23.4567"`), built by a decimal shift done on the digit string. It is omitted when CET is `0` (= unknown). `effectiveRate` is `{ periodicity, fixedPercent, indexer? }`, taken from the `EFFECTIVE` entry. `NOMINAL` entries are ignored. |
| Q6 | **Input and output shape.** Input is `{ connectionId?, includeSettled? = false }`, with no cursor. Output is `{ contracts[], totals: [{ currency, outstanding }], totalContracts, unavailable[] }`. Each contract carries `connectionId`, `institution`, and `balanceUpdatedAt` when reported. Sort order: see "Sort order under the fallback" below. |
| Q7 | **No `getBalance`/`getAccounts` change.** Do not wire loans into `getBalance`/`getAccounts`. Record the gap in the design doc and draft a follow-up issue text there (do not create the issue). |

### What the shape probe settled

Source: `28-loans-shape.txt`, 3 contracts on 2 of 5 items. Items with no loans return `total=0, totalPages=1`.

- **Next due date:** absent. The only date fields are:
  - `dueDate` (the contract end)
  - `firstInstallmentDueDate` (null on the overdraft)
  - `installments.balloonPayments[].dueDate` (overdraft only)

  So `nextInstalment.dueDate` does not exist in the domain at all.
- **CET is a fraction:** 6 decimals, < 1 (1 = 100%), on both personal loans. It is the integer `0` on the overdraft, which means omitted.
- **The `EFFECTIVE` `interestRates[].preFixedRate` is also a fraction** (6 decimals, < 1). So CET and the effective rate share one conversion: fraction → percent, shift by 2.
- **Risk (noted, not handled):** the overdraft carries only a `NOMINAL` entry, and its `preFixedRate` uses a different scale (1..100, 5 decimals). NOMINAL is ignored by Q5, so nothing reads it. A future EFFECTIVE entry on a different scale would be misreported by 100×.
- **Money has 2–4 decimals:** `contractOutstandingBalance` has 2, `nextInstallmentAmount` and `paidAmount` have 4, and `contractAmount` is an integer. All of it goes through `toCents` (half away from zero, no floats). The tests pin 4-decimal rounding.
- **Instalments:** on the active loan, `contractRemainingNumber` is `0` while `dueInstallments` is > 0. "Remaining" therefore comes from `dueInstallments`, and `contractRemainingNumber` is not read.
- **The three sample contracts:**

  | Contract | `type` / `kind` | Balance | Other fields | Default view |
  |---|---|---|---|---|
  | Settled personal loan | — | `contractOutstandingBalance 0` | `settlementDate` set, `totalRemainingAmount 0`, `nextInstallmentAmount 0`, due/past-due 0 | settled, hidden |
  | Overdraft | `kind LOAN`, `type CHEQUE_ESPECIAL` | outstanding 0 | `nextInstallmentAmount`/`totalRemainingAmount` null, every instalment count 0, `contractOutstandingBalanceUpdatedAt` null | settled, hidden |
  | Active loan | — | outstanding > 0 | due > 0, `settlementDate` null | shown |

- **`taxPeriodicity`:** a 6-character string. The probe did not print it as an enum (the research doc says "yearly"). Pass it through as an opaque `periodicity` string. Do not close it into an enum: there is no evidence of the value set.
- **Nullability:**
  - Fields that were null in at least one sample get `.nullable()`: `nextInstallmentAmount`, `settlementDate`, `firstInstallmentDueDate`, `payments.contractOutstandingBalanceUpdatedAt`, `interestRates[].postFixedRate`.
  - Fields that held a value in all three samples are required.
  - A bank that breaks that contract makes its connection `unavailable` with `bad-response`. That is visible, never silent, which is the project's rule.

### Sort order under the fallback

Q6 says "next due date asc, then id". With no next due date field, the sort key becomes **`contractDueDate` ascending, then `id`**. This is the only consequence of the fallback on Q6. Write it in the design doc and in the tool description ("ordered by contract end date").

---

## Acceptance tests

Before writing these, read `testing-philosophy`. Every test below drives the public surface: the MCP tool (`handleGetLoans` or the assembled server) fed by the **real Pluggy client** (`createPluggyClient`) over `tests/fakes/fake-fetch.ts`. Only the network is faked. No assertion touches walker internals, mapper calls or spy counts.

**Harness.** Add a small helper in `tests/mcp/tools/loans.test.ts`. It builds an `ok: true` Source whose `bank` is `createPluggyClient({ fetch: fakeFetch(handler), … })` (the same options as `harness()` in `tests/pluggy/client.test.ts`), with `toFailure` from `src/pluggy/errors.ts`, and `reader`/`writer` taken from `fakeSource()`. The handler serves:

- `/items/{id}` with `itemBody`
- `/loans?itemId=…` with pages built from the synthetic fixture

dependency-cruiser's `only-bin-builds-infrastructure` binds only `src/cli|src/mcp`, so tests may import `src/pluggy`.

```gherkin
Scenario: AT1 (e2e, critical path) An open personal loan reports what the bank reported
  Given the assembled MCP server (createServer + in-memory MCP client) is backed by the real Pluggy client
    And a fake network serves the synthetic /loans fixture for conn-1 (settled loan, active loan) and conn-2 (overdraft, plus an empty item)
  When the client calls getLoans with no arguments
  Then the request for each connection is GET /loans?itemId=<id>&pageSize=500&page=1
    And exactly one contract comes back: the active personal loan, with kind "loan" and productType "CREDITO_PESSOAL_SEM_CONSIGNACAO"
    And it reports outstanding "1234.57", nextInstalmentAmount "345.68" (4-decimal wire values rounded half away from zero to cents), contractDueDate as a YYYY-MM-DD day, and balanceUpdatedAt
    And cetAnnualPercent is "23.4567" for a wire CET of 0.234567, and effectiveRate is { periodicity, fixedPercent: "21.3456", indexer: "PRE_FIXADO" } from the EFFECTIVE entry (never the NOMINAL one)
    And instalments are { total, paid, remaining: <dueInstallments>, overdue: <pastDueInstallments> }
    And it carries no next-due-date field at all
    And totals is [{ currency: "BRL", outstanding: "1234.57" }], totalContracts is 1, unavailable is []

Scenario: AT2 The overdraft is labelled overdraft, and kinds map from type where kind lies
  Given contracts whose (type, kind) are, in a table:
    | CHEQUE_ESPECIAL            | LOAN                         | → overdraft        |
    | CREDITO_PESSOAL_…          | UNARRANGED_ACCOUNT_OVERDRAFT | → overdraft        |
    | CREDITO_PESSOAL_…          | LOAN                         | → loan             |
    | FINANCIAMENTO_…            | FINANCING                    | → financing        |
    | DESCONTO_…                 | INVOICE_FINANCING            | → invoiceFinancing |
  When getLoans is called with includeSettled: true
  Then each contract's kind is the mapped value and productType is the raw type
  And when one connection returns a contract with an unknown kind ("LEASING"), that connection is listed in unavailable with kind "bad-response", while the other connection's contracts are still returned

Scenario: AT3 A CET of 0 reports CET as unknown, never as 0%
  Given an outstanding contract whose wire CET is 0 and which has no EFFECTIVE rate (the overdraft's real shape, with a balance)
  When getLoans is called
  Then that contract has neither a cetAnnualPercent nor an effectiveRate field (absent, not "0" or "0.00")
    And a contract with CET 0.2 reports cetAnnualPercent "20", one with 1.5 reports "150", and one with 0.000001 reports "0.0001"

Scenario: AT4 Settled contracts appear only with includeSettled, and the filters reach the request
  Given conn-1 has the settled personal loan and the active loan, and conn-2 has the unused overdraft (outstanding 0, no due or overdue instalments)
  When getLoans is called without includeSettled
  Then only the active loan is returned, and totalContracts is 1
  When getLoans is called with includeSettled: true
  Then all three are returned, ordered by contractDueDate then id, and totals still sum only outstanding balances
  And a contract whose outstanding balance is null is returned in both calls, without an outstanding field, and is left out of the totals
  And getLoans with connectionId "conn-2" sends /loans requests for conn-2 only
  And an unconfigured connectionId returns isError content, and no /loans request is sent

Scenario: AT5 A failing connection is reported without hiding the others
  Given conn-1's /loans answers 500 and conn-2 answers with an outstanding contract
  When getLoans is called
  Then conn-2's contract and totals are returned, and unavailable is [{ connectionId: "conn-1", kind, message }] with the kind toFailure assigns
  And when every selected connection fails, the tool returns isError content saying no loan data could be collected
```

AT1 is the e2e floor. This is an MCP server: the highest practical end-to-end test is the assembled server over the MCP protocol, with the real adapter and nothing stubbed above the network. Put it in `tests/mcp/server.test.ts`, next to `invokes getInvestments through the assembled server`. AT2–AT5 are integration tests in `tests/mcp/tools/loans.test.ts`, as table tests where the scenario is a table.

**Supporting (non-AT) tests, also written first:**

- `tests/core/loans.test.ts` covers pure logic, as tables:
  - `collectLoans`: rejected → unavailable, an empty result is healthy, partial success survives.
  - `isSettled`: the 0/null/due/overdue matrix.
  - `sortLoans`: by contractDueDate, then id; null dates last.
  - `summarizeLoans`: per currency, ascending; null balances skipped.
- `tests/pluggy/money.test.ts` gets a table for `fractionToPercent`: 0.234567→"23.4567", 0.2→"20", 0.05→"5", 1.5→"150", 0.000001→"0.0001", 0.123→"12.3", 1e-7→"0.00001". Check first whether a money test file exists (`tests/pluggy/` has none today). If not, the cases go in `tests/pluggy/mapper.test.ts` or a new `money.test.ts`, mirroring `src/pluggy/money.ts`.
- `tests/pluggy/client.test.ts` gets the walker behaviour, through `client.getLoans`, mirroring the investment cases:
  - concurrent item + pages walk to `totalPages`
  - a metadata table: page mismatch, fractional/negative total, `totalPages < 1`, total/totalPages drift
  - duplicate ids across pages
  - empty single page (`total 0, totalPages 1`)
  - failure attribution (`loans <id>` / `connection <id>`)
- `tests/pluggy/wire.test.ts`: the synthetic fixture parses with `LOAN_PAGE`; a contract missing a required field is rejected.

---

## Design patterns

- **Adapter (anti-corruption layer).** `src/pluggy/loan-mapper.ts` is the only place that knows about the Pluggy loan vocabulary: the lying `kind`, `CHEQUE_ESPECIAL`, CET-zero-means-unknown, `dueInstallments` versus `contractRemainingNumber`. Core and MCP see only `LoanContract`. This is the same boundary `mapper.ts`/`transaction-mapper.ts` already hold (ADR §14.0). The file is new because `mapper.ts` is at 212 lines.
- **Generic page walker (Extract Function, not a GoF pattern).** Investments, loans and #29 share one algorithm:
  1. fetch page 1;
  2. validate its metadata;
  3. fetch pages 2..N in parallel;
  4. validate that they agree;
  5. reject duplicate ids.

  A plain generic function parameterised by `path` + page `schema` is enough. No class or Template Method is needed, because the varying part is data, not steps. Its signature is `walkOffsetPages<Row extends { readonly id: string }>(get: Getter, path: string, schema: z.ZodType<OffsetPage<Row>>, describe: string): Promise<readonly Row[]>`. That is 4 params, within `max-params`. `path` carries the base query (`/loans?itemId=…`), and the walker appends `&pageSize=500&page=N`. The `Getter` type moves there, exported.
- The collector and the tool mirror `collectInvestments`/`getInvestments` by design. No new pattern.

---

## Tasks

Each task is red → green → refactor. Write the listed tests first, watch them fail for the right reason, then implement.

### Task 0: Record the design and build the fixture

1. Write `docs/plans/2026-12-13-get-loans-design.md`, and copy this plan to `docs/plans/2026-12-13-get-loans-plan.md`. The design doc has these sections:
   - **Purpose**
   - **Public tool:** the input/output shape, the field list, omission rules.
   - **Domain boundary.**
   - **Provider handling:** the shape-probe findings above, the fallback C rationale, the CET/rate scale, the NOMINAL-scale risk, nullability.
   - **Failure behaviour.**
   - **Non-goals:** no next-due-date projection, no `totalRemainingAmount`, no early-payoff simulation, no `releases[]` history.
   - **Gap:** `getBalance`/`getAccounts` do not include loans. `ACCOUNT_TYPES.loan` and `balance.ts`'s `loanCents`/`hasLoans` are dead, and ADR §14.1 promised them. A loan is not an Account, so this needs its own decision.
   - **Draft follow-up issue:** title, goal, context, ACs. Do not create it.
2. Create the synthetic fixture `tests/fixtures/loans-page.json`. It is one `/loans` page envelope (`total 3, totalPages 1, page 1`) carrying three contracts that mirror the probe's shapes, using exactly the probe's key names and null patterns. The values are invented and round, and nothing comes from the user's data.
   - **Settled personal loan:** outstanding `0`, `settlementDate` set, `totalRemainingAmount 0`, `nextInstallmentAmount 0`, 3/3 paid, due/past-due `0`, CET `0.234567`, NOMINAL + EFFECTIVE entries.
   - **Active personal loan:**
     - outstanding `1234.567` (3 decimals, so rounding is exercised; the probe saw 2, but any count must round right)
     - `nextInstallmentAmount 345.6789`, `totalRemainingAmount` with 4 decimals
     - `contractRemainingNumber 0`, `dueInstallments 4`, `pastDueInstallments 0`, `settlementDate null`
     - CET `0.234567`, EFFECTIVE `preFixedRate 0.213456`, NOMINAL `0.19`, and `releases: []`

     Use `1234.565`, not `1234.567`, if the AT wants a half-cent case. Pick one value and keep AT1's expected strings consistent with it.
   - **Overdraft:** `type CHEQUE_ESPECIAL`, `kind LOAN`, outstanding `0`, `nextInstallmentAmount null`, `totalRemainingAmount null`, every instalment count `0`, `firstInstallmentDueDate null`, `contractOutstandingBalanceUpdatedAt null`, CET `0`, a single NOMINAL entry with `preFixedRate 12.34567`, and `balloonPayments[0].dueDate` set.
   - Use fake UUID-shaped ids (`00000000-0000-4000-8000-00000000000N`).

   The tests derive their variants (an unknown kind, a null balance, an outstanding overdraft, other kinds) from these three by spreading overrides, in a builder next to `itemBody` in the test file.

### Task 1: Core domain, contract and collector

- New: `src/core/loan.ts`
  - `LOAN_KINDS` as a const object, plus the derived `LoanKind` union.
  - `LoanContract` (all fields readonly):

    | Field | Type |
    |---|---|
    | `id`, `connectionId`, `institution`, `productName`, `productType` | `string` |
    | `kind` | `LoanKind` |
    | `currency` | `string` |
    | `contractAmountCents` | `number` |
    | `outstandingCents` | `number \| null` |
    | `balanceUpdatedAt` | `Date \| null` |
    | `nextInstalmentAmountCents` | `number \| null` |
    | `contractDueDate` | `string` (YYYY-MM-DD) |
    | `instalments` | `{ total, paid, remaining, overdue }`, all numbers |
    | `cetAnnualPercent` | `string \| null` |
    | `effectiveRate` | `{ periodicity: string; fixedPercent: string; indexer: string } \| null` |

- New: `src/core/loans.ts`, mirroring `src/core/investments.ts`: `collectLoans(bank, connectionIds, toFailure)` (`Promise.allSettled`), `isSettled`, `sortLoans`, `summarizeLoans` → `{ currency, outstandingCents }[]`.
- Modify: `src/core/contracts.ts` to add `getLoans(connectionId: string): Promise<readonly LoanContract[]>` to `Bank`, next to `getInvestments`.
- Every `Bank` implementer must compile:
  - `tests/fakes/fake-bank.ts`: a `loans` option, `getLoans` (it records `loans:<id>`, honours `unreachable`, calls `answer()`), and a `loanContract(id, overrides)` builder next to `investmentPosition()`.
  - `tests/fakes/fake-source.ts`: add `"loans"` to the Pick and forward it.
  - The inline `Bank` in `tests/core/accounts.test.ts`.
  - `src/pluggy/client.ts`: temporarily `getLoans: async () => []` until Task 3, or do Task 3 in the same red/green cycle.
- Tests: `tests/core/loans.test.ts` (supporting tests above).

### Task 2: Wire schema, percentage conversion and loan mapper

- **`src/pluggy/loan-wire.ts` (new).** `LOAN` and `LOAN_PAGE` go in their own file because `wire.ts` is already 266 lines, over the `max-lines` 250 sensor. Give it a docblock pointing to the shape probe. The schema declares only the fields the mapper reads:
  - `id`, `productName`, `type`, `kind` (`z.string()`; the mapper rejects unknown values with a named message)
  - `contractAmount`, `currencyCode`, `dueDate`, `CET`
  - `nextInstallmentAmount` (`.nullable()`)
  - `installments.{totalNumberOfInstallments, paidInstallments, dueInstallments, pastDueInstallments}`
  - `payments.{contractOutstandingBalance, contractOutstandingBalanceUpdatedAt (.nullable())}`
  - `interestRates[].{taxType, taxPeriodicity, preFixedRate, referentialRateIndexerType}`

  Use an `offsetPage(row)` helper or inline the envelope; keep it identical in shape to `INVESTMENT_PAGE`.
- **`fractionToPercent(value: number): string` in `src/pluggy/money.ts`.** It reuses the private `parseDecimalDigits` (already exponent-safe), shifts the decimal point 2 places on the digit string, and trims trailing zeros and the trailing dot. No float arithmetic.
- **`src/pluggy/loan-mapper.ts` (new), `toLoan(row: WireLoan, connection: Connection): LoanContract`:**
  - `kind` via `toLoanKind(type, kind)`. Overdraft first (`CHEQUE_ESPECIAL` or `UNARRANGED_ACCOUNT_OVERDRAFT`), then `LOAN`/`FINANCING`/`INVOICE_FINANCING`. Anything else throws `ResponseShapeError("Pluggy returned an unrecognised loan kind: <kind>")`, following the `toAccountType` precedent.
  - Money via `toCents`.
  - `contractDueDate` via the UTC-day conversion bills already use. Export `utcDayOf` from `mapper.ts` with a `what` label argument, so the bill message stays "invalid bill date". Do not duplicate it.
  - `cetAnnualPercent`: `null` when `CET === 0`, else `fractionToPercent(CET)`.
  - `effectiveRate`: the first `taxType === "EFFECTIVE"` entry → `{ periodicity: taxPeriodicity, fixedPercent: fractionToPercent(preFixedRate), indexer: referentialRateIndexerType }`, or `null` when there is none. NOMINAL is ignored.
  - `instalments.remaining = dueInstallments`, `overdue = pastDueInstallments`.
  - Keep each function under complexity 6 and 50 lines.
- **Tests:**
  - `tests/pluggy/wire.test.ts`: the fixture parses, and a missing required field fails.
  - The percentage table (Supporting tests).
  - `tests/pluggy/loan-mapper.test.ts`: only for what the ATs cannot reach cheaply (date conversion errors). Prefer to prove mapping through AT2/AT3 rather than duplicating it here.

### Task 3: Extract `walkOffsetPages`, migrate investments, add `getLoans`

- **`src/pluggy/offset-pages.ts` (new).** It holds `Getter`, `OffsetPage<Row>` and `walkOffsetPages`. The bodies of `validateFirstInvestmentPage`/`validateFollowingInvestmentPages`/the duplicate check move here, generalised. Messages are built from `describe` and the page number, for example `"${describe}: page 2 reported page 3"` and `"${describe}: id X was already seen"`.
- **`client.ts`:**
  - `createInvestmentWalker` becomes `Promise.all([get(item), walkOffsetPages(get, "/investments?itemId=…", INVESTMENT_PAGE, "investments <id>")])`, then `toInvestment` + the withdrawn filter.
  - Add a `createLoanWalker`, the same shape with `LOAN_PAGE` and `toLoan`.
  - Wire `getLoans: walkLoans`.
  - `client.ts` should shrink from 268 lines towards 250.
- **Keep the item request first.** The existing test `gets every investment page concurrently with its item…` asserts that the item request starts before page 1. Call `get(item…)` first inside `Promise.all`.
- **Regex updates in `tests/pluggy/client.test.ts`.** The investment metadata and duplicate tests assert message text: `connection ${ID}` and `/Investment duplicated/`. With the generic walker, the messages carry `describe` (`investments ${ID}`) instead. Update only those regexes, to `investments ${ID}` and `/duplicated/`, and keep the `ResponseShapeError` instanceof and `page N` assertions. Those are what the user observes: the error kind `bad-response`, and which page. Record this in the commit/PR as the one deliberate test edit of the refactor. Every other investment test must stay green untouched.
- **Tests:** the loan walker cases listed under Supporting tests.
- **Then** run `npm run mutation` (CLAUDE.md: changes in `src/core`/`src/pluggy`). Read the survivors in `offset-pages.ts`, `loan-mapper.ts`, `money.ts` and `core/loans.ts`, and add the missing assertions or suppress each with a reason.

### Task 4: The MCP tool

- **`src/mcp/tools/loans.ts` (new).** It exports `GET_LOANS_DESCRIPTION`, `registerGetLoans` and `handleGetLoans(deps, input)`.
  - **Input:** `z.object({ connectionId: z.string().min(1).optional(), includeSettled: z.boolean().default(false) })`.
  - **Flow:**
    1. Validate; invalid input → `finishToolError`.
    2. Configuration problems → `configurationProblems`.
    3. An unknown `connectionId` → isError, before any provider access.
    4. Call `collectLoans`.
    5. If every selected connection failed → isError.
    6. Otherwise drop settled contracts unless `includeSettled`, then sort, summarise, format.
  - **Format:**
    - Money goes through `toDecimal`.
    - Dates are `YYYY-MM-DD`; `balanceUpdatedAt` is ISO.
    - Each contract becomes `{ id, connectionId, institution, product, productType, kind, currency, contractAmount, outstanding, nextInstalmentAmount, contractDueDate, balanceUpdatedAt, instalments, cetAnnualPercent, effectiveRate }`, run through `prune`. Absence means unknown, and `0` survives.
    - The response is `{ contracts, totals: [{ currency, outstanding }], totalContracts, unavailable }`.
  - **Logging:** follow `getInvestments` (started/finished, durationMs, counts).
- **The description** uses the three-part template:
  - One line on what it does.
  - Use this tool when: debts, outstanding balances, the next payment amount, cost of credit; also overdraft use.
  - Returns: contracts in BRL-style decimal strings ordered by contract end date. Per-currency totals of outstanding balances. CET as an annual percent, absent when the bank did not report it. **The date the next instalment falls due is not reported by the bank, so only the contract end date is given.** Settled contracts only with `includeSettled`. Unavailable connections are listed.
- **`src/mcp/server.ts`:** import it and add `registerGetLoans` to `REGISTRARS` after `registerGetInvestments`.
- **`tests/mcp/server.test.ts`:** add `"getLoans"` to the name list after `"getInvestments"`, and add AT1.
- **Tests:** AT2–AT5 in `tests/mcp/tools/loans.test.ts`.

### Task 5: README

- **Tools:** after `getInvestments`, add "`getLoans`: loan, financing and overdraft contracts across your connections, with outstanding balances, the next instalment amount, CET and totals per currency."
- **What it cannot see:** add one bullet. It says three things:
  - The bank does not report when the next instalment falls due, so `getLoans` gives the contract's end date and the next amount, never a guessed date.
  - A CET of zero is reported as unknown.
  - Loans are not included in `getBalance`.

  Write it in the README's voice (humanizer).
- **CHANGELOG:** not touched. It is hand-written at release time.

---

## Risks (specific to this change)

1. **NOMINAL rate scale differs** (1..100 on the overdraft, versus fractions elsewhere). It is ignored today. If Pluggy ever sends an EFFECTIVE entry on that scale, `fixedPercent` is off by 100× with no error.
2. **Three samples from one connector.** Fields made required from this probe may be null at other institutions. The failure mode is a `bad-response` unavailable connection, which is visible but costs that connection's loans until a schema fix ships.
3. **Merge conflicts with #26/#30** in `src/mcp/server.ts` (imports + `REGISTRARS`), `tests/mcp/server.test.ts` (tool name list) and `README.md` (Tools list). Resolve by keeping both entries. This branch does not touch CHANGELOG.md.
4. **The investment walker refactor** changes two message regexes in `client.test.ts`. Reviewers must see that as intentional (message wording only; error class and page attribution unchanged).
5. **Totals skip contracts whose outstanding balance is null.** The fixed Q6 totals shape has no field to say so. The per-contract absence of `outstanding` is the only signal; the design doc notes it.

---

## Finish Line

Base branch: `main` · Branch: `feat/28-get-loans` · Ticket: GitHub issue #28.

### Basic Package (before every commit, in CI order)

1. **Static analysis:** `npm run typecheck`.
2. **Lint:** `npm run lint`, narrowed to the changed `.ts`/`.js` files where convenient. Fix warnings in new files.
3. **Dependency rules:** `npm run deps`.
4. **Tests:** `npm test`. All pass, and the output shows the suite actually ran.

Not in the package: `npm run build`, `npm run coverage` (a report) and `npm run mutation` (run on demand in Task 3).

### Review and ship

1. Implementation review of the staged changes. Apply the real findings before committing.
2. Commit in two steps, each preceded by a green Basic Package:
   - `docs: record the getLoans design and plan` (this file and the design doc);
   - `feat: add getLoans for loan, financing and overdraft contracts` (everything else). The body notes the shared `walkOffsetPages` extraction, the two investment message regexes it changed, and the evidence behind the next-due-date fallback and the CET fraction scale.
3. Bug review of `git diff main...HEAD`; commit any fixes as `fix: <what>` after a green Basic Package.
4. Open the PR against `main` with `Closes #28`. Mention the parallel branches #26/#30 and their trivial conflict points, and the `getBalance` loans gap with the follow-up issue draft from the design doc.
