# Card bill payments: match the checking debit to the connected card's credit and leave both out of the totals. Implementation plan (#43)

**Goal:** a checking-account debit and a connected card's credit for exactly the same amount, no more than 3 days apart, are one bill payment. Both rows leave `spent` / `received` in `summarizeTransactions` and `compareSpending` (every `groupBy`, both `cardsBy`), in the `withoutSubcategory` report, and in `previewSpendingGroup` (months and diagnostics). They stay in their group's `total` and `count`, as excluded rows always have (ADR-0002). The match replaces the Pluggy label as the deciding signal for checking-account debits. A payment to a card that isn't connected has no partner, so it keeps counting. A manual correction wins over the match, and only for the corrected row.

**Inputs:** issue #43 (= `docs/backlog/15-card-bill-payments-count-as-spending.md`), the intake brief and its real-data probes (throwaway scripts outside the repo that print anonymised counts only), Marcus's final decisions 43-Q1…Q5 (table below). Branch `fix/43-card-bill-payments`, base `origin/main` @ `f8ceaef` (#39, #50 and #54/#48 merged; `max-lines` sensor at 500, ADR-0017). CI green, baseline **1965 tests, 0 fail** (measured while planning).

**Runtime:** Node 26, the default `node`. Never `nvm use`. A test run that prints `tests 0` executed nothing and is a failure. Live Pluggy calls happen only in the live AC check, from throwaway scripts outside the repo that print anonymised counts, booleans and percentages, never amounts, descriptions or ids. Every test uses synthetic rows with invented amounts, never the figures quoted in the issue.

**Naming:** the totals tool is `summarizeTransactions`. The old name (`get` + `Transactions` as one word) must not appear anywhere this branch touches. The core matcher is called "bill payment" everywhere (`bill-payment.ts`, `billPayment`), never "match": `match` is #54's filter, and mixing the two words would confuse readers of `spending-period.ts` and the preview.

---

## Decisions in force (Marcus, final)

| # | Decision |
|---|---|
| 43-Q1 = A | Pair a checking-account debit with a card credit of **exactly** the same amount (`debit.amountCents === -credit.amountCents`) within **±3 days** (`|daysBetween| <= 3`, inclusive). |
| 43-Q2 = A | **One-to-one**: a row is in at most one pair. Tie-break, in order: same `connectionId` first, then fewer days apart, then id (debit id, then credit id), so the result does not depend on row order. Cross-bank payments still pair. |
| 43-Q3 = A | For checking-account debits **the match decides**: an uncorrected debit Pluggy labelled `05100000` with no connected-card partner now **counts as spending**. The `05100000` label still excludes card-side rows (any sign) and checking-account credits, and any row the user corrected to `05100000` (override or counterparty rule). `isSelfTransfer` stays as it is for its other callers (recurring payments, bill rows, bill summary): the totals get a separate, narrower predicate. |
| 43-Q4 = A | A manual correction affects only the corrected row. Its partner stays excluded: the matcher pairs on structure, ignoring categories, so the corrected row still consumes its partner. |
| 43-Q5 = A | A card credit with no matching checking debit (bill paid from an unconnected account) is **out of scope**: it keeps counting as today. A follow-up issue covers it. |
| Shape | One PR, two commits. The flag is stamped by a pre-pass in `readSpendingPeriod` with its own **unfiltered** candidate query: it ignores every user filter (`accountType`, `accountSubtype`, `categories`, `search`, amounts, `match`, and #45's coming `group`). `RULES` gets one line, `billPayment && !isManualCategory → excluded`, reusing #50's table and `isManualCategory`. No CACHE or DATA migration. |
| #54 merged | `previewSpendingGroup`'s diagnostics (rule hits, excludes, top counterparties, near misses) call the same matcher in this PR, so they agree with the monthly totals. |
| ADR | Pre-assigned **0018**. One decision, one file; no second record planned (see Own calls). Never another number. Accepted ADRs (0002, 0010, 0011, 0013) are not edited: 0018 says what it refines. |

## What exploration established (grounding)

- **The rule table.** `src/core/aggregate.ts:78-83`: `RULES = [pot && !manual → saved, isSelfTransfer → excluded, isInvestment → saved]`, then the sign (`classify`, `:86`). `Rule.applies` takes `DerivedTransaction`; `CountedTransaction = DerivedTransaction & { billMonth? }` (`:27`) is what `groupRows`/`aggregate` already accept. `Classification` is exported. File: 262 lines incl. comments, far under the 500 sensor.
- **The label rule.** `src/core/self-transfer.ts`: `isSelfTransfer(row) = row.category === "04000000" || row.subcategory === "05100000"` (resolved subcategory, ADR-0011). Callers: `aggregate.ts:81` (totals), `bill-rows.ts:21` (`derivePostedCents`, card rows), `recurring-payments.ts:69` (`candidateRows`), `bill-summary-format.ts:78` (`topTransactions`, card rows). `isManualCategory` (`src/core/category-source.ts:44`) = `categorySrc ∈ {override, counterparty}`; `identity` rows resolve to `04000000` and are excluded by group.
- **The shared read.** `src/mcp/tools/spending-period.ts` `readSpendingPeriod` (`:94`) builds the filter with `toTransactionFilter(input, accounts)` and reads through a local `read(filter)` → `readRows` (date mode: `reader.query`; bill mode: `attributeToBills` over a query whose `undatedAccountIds` are the cards, stamping `billMonth`). The same `read` feeds `readSubcategoryGaps`. Callers: `summarizeTransactions` (`transactions.ts:124`), `compareSpending` (`compare-spending.ts:134`, once per period), `previewSpendingGroup` months (`preview-spending-group.ts:130`). `accounts` is always `loaded.accounts` (every connected account), not the filtered set.
- **The preview diagnostics** (`preview-spending-group.ts:137-141`) read `reader.flagMatch(toTransactionFilter(window, accounts), match)` → `previewDiagnostics({ flagged, layout, today })` (`src/core/match-preview.ts:54`), whose money figures all go through `groupRows`. Those rows never pass `readSpendingPeriod`, so today they would count a bill payment as spending while the months do not.
- **Fields the matcher needs are already cached:** `accountType`, `connectionId`, `localDate`, `amountCents`, `id` on `Transaction`. No migration.
- **Date helpers:** `daysBetween(from, to)` (`src/core/date.ts:33`), `addDays(date, delta)` (`src/core/calendar.ts:19`).
- **Tests and fakes.** `tests/fakes/transaction-builder.ts` (`tx`, `derived`: default `accountType: "BANK"`, `connectionId: "conn-1"`); `fakeSource` = real in-memory SQLite behind the real reader; `threeConnections()` gives `conn-1..3`, each a checking `acc-1/3/5` and a card `acc-2/4/6`; `tests/fakes/card-spending.ts` (`cardSpendingDeps`, `creditCard`, `spend`, `BILL_CYCLE_ROWS`, bills for `card-1`/`card-2`); `tests/storage/subcategories.test.ts` is the real-files + real-writer harness.
- **Fixtures that rely on the label alone** to exclude a checking debit (they break under Q3 and are fixed in commit 1, see Design §6): `tests/core/aggregate.test.ts:28-38` and `:160-172`; `tests/mcp/server.test.ts:421` (compare e2e, `${prefix}-bill`); `tests/mcp/tools/transactions.test.ts:417` (AT3 baseline, `bill-payment`) and `:479` (`mar-bill`); `tests/mcp/tools/compare-spending.test.ts:307` (#41 block, `bill-payment`; `:138-139` already has its card partner); `tests/mcp/subcategories.test.ts:37` (`card-bill`); `tests/storage/subcategories.test.ts:27-28` (`card-bill`, `card-bill-2`); `tests/mcp/match.test.ts:39` (`card-bill`); `tests/mcp/tools/preview-spending-group.test.ts:36` (`bill-pay`). Recurring-payments tests (`tests/core/recurring-payments.test.ts:326`, `tests/mcp/tools/recurring-payments.test.ts:130`) and bill tests (`tests/core/bill-rows.test.ts`, `tests/mcp/tools/bills.test.ts:269`) also use unmatched `05100000` rows and must stay green **untouched**: they are the proof that Q3 did not leak into the other callers.

---

## Design

### 1. Core matcher: new `src/core/bill-payment.ts` (pure)

```ts
/** How far apart, in days, the two sides of a bill payment may be (ADR-0018). */
export const BILL_PAYMENT_DAYS = 3;

/** The ids of every row that is one side of a bill payment, paired one to one. */
export function pairBillPayments(candidates: readonly DerivedTransaction[], today: string): ReadonlySet<string>;

/** `rows` in the same order, the paired ones carrying `billPayment: true`; `billMonth` and every other field kept. */
export function markBillPayments<Row extends CountedTransaction>(rows: readonly Row[], candidates: readonly DerivedTransaction[], today: string): readonly Row[];

/** The date range a candidate read must cover so every row in `rows` can find its partner and the partner's rivals. */
export function billPaymentWindow(rows: readonly { readonly localDate: string }[]): { readonly from: string; readonly to: string } | null;
```

- **Candidates.** Debit side: `accountType === "BANK"`, `amountCents < 0`, `localDate <= today`. Credit side: `accountType === "CREDIT"`, `amountCents > 0`, `localDate <= today`. Nothing else: no category, no description, no `operationType` (Q1; the probe showed all three vary by bank). A card row exists only for a connected card, so "connected" needs no extra check. Rows are deduplicated by id.
- **Pairs.** Index credits by `amountCents` in a `Map<number, DerivedTransaction[]>` (never a plain object keyed by a string). For each debit, every credit at `-debit.amountCents` with `Math.abs(daysBetween(debit.localDate, credit.localDate)) <= BILL_PAYMENT_DAYS` is a candidate pair `{ debit, credit, crossBank, days }`.
- **One to one (Q2).** Sort candidate pairs by `crossBank` (same connection first), then `days`, then `debit.id`, then `credit.id` (`localeCompare`), and accept greedily when neither id is taken. The order is total, so permuting the input never changes the result.
- **`billPaymentWindow`:** `null` for no rows; else `[min localDate − 2×BILL_PAYMENT_DAYS, max localDate + 2×BILL_PAYMENT_DAYS]` via `addDays`. Twice the window, because a partner 3 days away can itself have a rival 3 days further, and the one-to-one choice must see that rival to be the same whichever period asks (see Own calls).
- No ternaries, functions under 50 lines / complexity 6 (the `local/complexity-ceiling` error). Docblock: what a bill payment is, why structure only, the tie-break, and that the pairing ignores categories on purpose (Q4).

### 2. The rule: `src/core/aggregate.ts` + `src/core/self-transfer.ts`

- `CountedTransaction` gains `readonly billPayment?: true` with a docblock line ("one side of a bill payment of a connected card, stamped by the read (ADR-0018)").
- `Rule.applies` and `classify` take `CountedTransaction` (the type `groupRows` already passes).
- `RULES` becomes, in this order:
  ```ts
  { applies: (row) => isSavingsPot(row) && !isManualCategory(row), outcome: "saved" },
  { applies: (row) => row.billPayment === true && !isManualCategory(row), outcome: "excluded" },
  { applies: isExcludedTransfer, outcome: "excluded" },
  { applies: isInvestment, outcome: "saved" },
  ```
  The pot rule stays first (a pot row is saved even if it happened to pair). The new line comes before the investment rule (a paired row is excluded, never saved). The array's comment gains one sentence on the new line. Keep the existing Stryker comments (no mutation run is planned; they stay as they are).
- **Q3, narrowly:** `self-transfer.ts` keeps `isSelfTransfer` **byte-for-byte** and adds
  ```ts
  /**
   * The category half of what the spending totals leave out (ADR-0018). Same
   * as `isSelfTransfer`, except that a checking-account debit only Pluggy
   * called a card bill payment is not left out by that label: the match with
   * a connected card decides (`billPayment`), so a payment to a card that
   * isn't connected keeps counting. A correction to `05100000` still excludes.
   */
  export function isExcludedTransfer(row: DerivedTransaction): boolean
  ```
  = `row.category === SELF_TRANSFER_GROUP || (row.subcategory === CARD_BILL_PAYMENT && !isLabelOnlyCheckingDebit(row))`, where `isLabelOnlyCheckingDebit(row) = row.accountType === "BANK" && row.amountCents < 0 && !isManualCategory(row)` (use `ACCOUNT_TYPES.bank`). `self-transfer.ts` imports `isManualCategory` from `category-source.ts` (core → core; `npm run deps` confirms no cycle). The `isSelfTransfer` docblock gains one line: "The spending totals use `isExcludedTransfer` instead (ADR-0018); recurring payments and the bill summary keep this one."

### 3. The pre-pass: `src/mcp/tools/spending-period.ts`

- New exported helper, the one place the candidate read lives:
  ```ts
  /**
   * Stamps `billPayment` on the rows that pay, or are paid by, a connected
   * card (ADR-0018). The candidates come from their own read over every
   * checking account and card, ignoring the request's filters, because a
   * summary of the checking account alone must still see the card's credit
   * to know the debit was a bill payment.
   */
  export function withBillPayments<Row extends CountedTransaction>(options: {
    readonly reader: Pick<TransactionReader, "query">;
    readonly accounts: readonly Account[];
    readonly rows: readonly Row[];
    readonly today: string;
  }): readonly Row[]
  ```
  `billPaymentWindow(rows)` → `null` means return `rows` unchanged with no query. Otherwise the candidate filter is built **from scratch**: `{ accountIds: <ids of BANK and CREDIT accounts>, from, to }`. Nothing is spread from the request's filter, so `match`, `search`, `categories`, amounts, `accountType`/`accountSubtype`, `undatedAccountIds`, `limit`/`after` and #45's future `group` cannot leak in. Then `markBillPayments(rows, candidates, today)`.
- `readSpendingPeriod`: the local `read` becomes `(filter) => { const period = readRows(...); return { ...period, rows: withBillPayments({ reader, accounts, rows: period.rows, today }) }; }`. The main rows and the `withoutSubcategory` rows both get stamped, so the lower bound agrees with the totals. The window comes from the rows actually returned: in bill mode a card row can be dated outside the range, and its partner must still be found. The docblock gains one sentence on the stamp.
- Cost: at most two extra indexed range reads per period (main + gaps), the same size as an unfiltered summary of the window plus 12 days.

### 4. The preview diagnostics: `src/mcp/tools/preview-spending-group.ts`

`readDiagnostics` stamps the flagged rows before judging them:
```ts
const flagged = prepared.reader.flagMatch(toTransactionFilter(window, accounts), match);
const rows = withBillPayments({ reader: prepared.reader, accounts, rows: flagged.map(({ row }) => row), today });
return previewDiagnostics({ flagged: flagged.map((entry, index) => ({ ...entry, row: rows[index] ?? entry.row })), layout: conditionLayout(match), today });
```
`markBillPayments` keeps the order and length, so zipping by index is safe. `?? entry.row` is only there to satisfy `noUncheckedIndexedAccess`. `match-preview.ts` stays untouched: its `groupRows` calls already read the flag through `classify`. Whether `FlaggedTransaction.row` should be typed `CountedTransaction` is left alone: the extra field survives at runtime and `groupRows` accepts the row. Only change the type if `tsc` asks. The preview's months already go through `readSpendingPeriod` and get the stamp for free.

### 5. Descriptions (append-style, one sentence each, after the existing exclusion sentence; humanize)

The existing sentence "Transfers between the user's own accounts and credit card bill payments stay in their group's total and count but are excluded…" stays as it is, and a new sentence goes right after it. Never rewrite the surrounding text: #45 edits the same strings.
- `SUMMARIZE_TRANSACTIONS_DESCRIPTION` (`transactions.ts`): "A bill payment is recognised by matching it to a connected card: a checking-account debit and a card credit of exactly the same amount, at most three days apart, are both left out whatever the filters, and a payment to a card that isn't connected still counts as spending, because it is the only record of that money."
- `COMPARE_SPENDING_DESCRIPTION` (`compare-spending.ts`), after "…credit card bill payments are left out…": "A bill payment is one a connected card's credit matches (same amount, at most three days apart). A payment to a card that isn't connected still counts."
- `PREVIEW_SPENDING_GROUP_DESCRIPTION`: no change. It already says the preview counts like `summarizeTransactions`.
- Description tests: in the new AT files (not `tests/mcp/tools/transactions.test.ts`), assert both descriptions mention "connected card" and "isn't connected", and that neither contains the old totals-tool name.

### 6. Fixtures that relied on the label (commit 1, same commit as the rule)

Rule: keep each test's intent and its expected figures. Give the checking debit its card partner, which now also exercises the match. A test whose point really was the label moves to the side where the label still decides. Never weaken an assertion, and never delete a test.
- `tests/core/aggregate.test.ts:28-38` ("does not count paying the card bill…"): stamp `billPayment: true` on `payment-out` and `payment-in` (the pre-pass's output, `aggregate` is the pure surface). `:160-172`: stamp `bill`. `:41-45` keeps passing (keys only); leave it.
- `tests/mcp/server.test.ts:421`: in `neither()`, add `${prefix}-bill-in` on the card `acc-2` (`conn-1`, `CREDIT`), +20_000, same `localDate`, `05100000`, and pass it under `transactions: { "acc-1": …, "acc-2": … }`. The deep-equal periods (`spent: "95.00"`, `"125.90"`) must not move. Two lines in a hotspot, nothing else. If bill mode then adds a `cards` entry to `periodA`, extend the expected object with what it shows rather than dropping the card.
- `tests/mcp/tools/transactions.test.ts:417` and `:479`: those blocks run on a recording store that hands every row to every query, so a partner credit would land in a group and move its signed `total` and the group order. Move `bill-payment` and `mar-bill` to the card side instead (`accountType: "CREDIT"`), where the label still decides: `BASELINE_GROUPS`, the per-axis sums and March's figures keep every value. The subcategory test that counts the store's reads ("grouping alone needs no coverage query") counts only the reads that start at the range, since the candidate read reaches six days before it.
- `tests/mcp/tools/compare-spending.test.ts:307`: add `bill-payment-in` on `card-1` (+20_000, `2026-11-15`). "Leaves the bill payment out" keeps `"30.00"` / `"150.00"`.
- `tests/mcp/subcategories.test.ts:37`: add `card("card-bill-in", "05100000", 50_000)` (card side). The `05100000` bucket's total becomes 0, so it moves to the end of the `byMagnitude` order: update the expected list's order (and the count if one is asserted), with `spent: "0.00"` still there.
- `tests/storage/subcategories.test.ts`: `spentOn` reads `aggregate(markBillPayments(rows, rows, TODAY), TODAY)` over `store.query(WIDE)` (`WIDE` covers both accounts). Add `card-bill-in` (`acc-card`, `CREDIT`, +50_000, `2026-05-04`, walked with `replaceAccount("acc-card", …)`) so "excludes an uncorrected credit card payment, as before" stays true through the match. **`card-bill-2`** ("still excludes … once only the snapshot remembers it") moves to the card side (`acc-card`, `CREDIT`, +40_000), and its assertion becomes "received 0 through the label". ADR-0011's snapshot proof stays on the side where the label still decides. The "corrected to food counts" test keeps `50_000`: the correction wins over the match (Q4).
- `tests/mcp/match.test.ts:39` and `tests/mcp/tools/preview-spending-group.test.ts:36`: add the partner card credit for `card-bill` / `bill-pay`. The match and preview figures must not move.
- Any other test the full suite turns red because of Q3 gets the same treatment, listed in the commit body.

### 7. ADR-0018 and README (commit 2)

- `docs/adr/0018-recognise-card-bill-payments-by-matching-the-connected-card.md` (MADR default template, `status: accepted`, `date: 2026-12-16`, `decision-makers: Marcus Xavier`). Title: "Recognise a card bill payment by matching the checking debit to the connected card's credit (refines 0002 and 0011)".
  - Context: the issue, minus personal amounts. Pluggy labels the checking debit `05100000` only on some banks; elsewhere it is a plain transfer `05000000`, or the card credit is an internal transfer or something else entirely. Today's exclusion trusts the label, so the same money counts twice. Probe outcome, worded generically: every labelled payment debit in a year had exactly one candidate on a connected card, same day or one day apart, always on the same connection, with no partial payments.
  - Drivers: the rule lives once in `classify` (ADR-0002); `compareSpending` = two summaries (ADR-0006); a correction always wins (ADR-0011/0013); nothing is recognised by description text (ADR-0013); a payment to an unconnected card is the only record of that spending.
  - Decision: Q1–Q4 as above, the unfiltered pre-pass, the `RULES` line, `isExcludedTransfer` for the totals while `isSelfTransfer` stays for recurring payments and the bill summary, and the preview diagnostics using the same matcher.
  - Considered options, each with its strongest argument and its cost:
    * Keep trusting `05100000`: zero code, but it misses most banks' payments.
    * Description text (`PAGAMENTO DE FATURA`, `DEB. AUTOM.`): catches today's banks, but it is one bank's wording and breaks silently; ADR-0013 already rejected it.
    * `operationType`: structured, but it varies per bank on the debit side and is missing on most card credits.
    * `Bill.payments` from `getBills`: the bank's own statement, but it is live-only (not cached, fetched only in bill mode), one connected card lists none, and one bill's payments did not include the amount.
    * Amount and window without one-to-one: simpler, but one card credit could hide two debits.
    * Allowing partial or summed payments: would catch a bill paid in two parts, but none exist in the data and false matches grow fast.
    * The label still excluding unmatched checking debits: no change for banks that label correctly, but it contradicts "a payment to an unconnected card still counts".
    * A correction releasing the partner too: symmetric, but correcting one row would silently move another (Q4).
  - Consequences, good and bad. Bad, because a refund or transfer of exactly the same amount within three days of a card credit is hidden (rare in the probe, and every hit was a real payment). Bad, because a card credit paid from an unconnected account stays in `received` (follow-up issue). Bad, because a debit synced before its card credit counts until the card syncs (`dataThrough` already flags that). Bad, because a pair straddling a period edge leaves each period separately, and the window doubling keeps the pairing stable only up to chains of two. Bad, because a user whose card isn't connected and whose bank labels the debit `05100000` now sees it as spending (intended). Neutral, because recurring payments and the bill summary keep the label (they don't read the totals). Confirmation: the ATs below and the live check.
- `docs/adr/README.md`: append one row for 0018 after 0017.
- `README.md` `## Categories`, line 130 ("One side effect…"): keep the sentence and append one: "A card bill payment is recognised by matching it to the connected card: the debit in your checking account and the credit on the card, same amount, at most three days apart, both stay out of the totals whatever the bank calls them. A payment to a card you haven't connected keeps counting, because it is the only record of that spending." Humanize.

### Design patterns

- **Rules table (Chain of Responsibility as data), extended by one entry.** `RULES` is the single place a row's outcome is decided (ADR-0002/0013). The flag adds one ordered line instead of a branch inside `classify`, so every axis, both card modes, the gaps report and the preview agree by construction.
- **Pre-pass stamp (Decorator on the row), like `attributeToBills`.** The read decorates rows with `billPayment` the same way bill mode stamps `billMonth`. `classify` stays pure and per-row, and the cross-row knowledge (who pays whom) lives in one pure core function, `pairBillPayments`.
- **Pure core + one thin orchestrator.** `bill-payment.ts` decides and `withBillPayments` only decides what to read. It is exported once and used by the two readers that bypass `readSpendingPeriod` (the gaps reuse `read`, the preview calls it directly). No pass-through layer: no new file in `mcp/tools`, because `spending-period.ts` already owns "how spending rows are read".
- **Greedy matching over a total order** (deterministic one-to-one assignment): simple, and stable under input permutation. An optimal bipartite matching buys nothing when the probe shows one candidate per debit.

---

## Acceptance tests (write first, red → green)

Behaviour-first against public surfaces: MCP tool calls and their JSON, the shared read `readSpendingPeriod` with a real store, and the core's exported functions. Fakes only at the Pluggy boundary (`fakeSource`, `fakeBank`) and the clock. Absent keys are asserted absent, never `null` (`prune()`). New ATs live in **new files** to stay clear of #45's appends to `tests/mcp/tools/transactions.test.ts`, `compare-spending.test.ts` and `server.test.ts`.

**AT1 (e2e, assembled server): "A month with a same-bank bill payment, a cross-bank one, an automatic debit Pluggy files as an internal transfer on the card, and payments to cards that aren't connected counts only real spending and income, under every groupBy, both cardsBy, and in compareSpending."** New `tests/mcp/bill-payments.test.ts`, `createServer({ source: fakeSource({ transactions, bills }) })` over `InMemoryTransport`, `threeConnections()` accounts, clock `2026-12-20`. November 2026 rows, generic descriptions and invented amounts:
- `purchase` card `acc-2` −300.00 `11000000`; `card-refund` `acc-2` +30.00 `11000000`.
- Same-bank boleto: `boleto` `acc-1` −300.00 `05000000` (no subcategory, the plain-transfer shape some banks use), paired with `boleto-in` `acc-2` +300.00 `05100000`, same day.
- Automatic debit: `auto-debit` `acc-3` −450.00 `05100000`, paired with `auto-in` `acc-4` +450.00 `05060000`, one day earlier (the automatic-debit shape).
- Cross-bank: `cross` `acc-5` −120.00 `05000000`, paired with `cross-in` `acc-2` +120.00 `08000000`, the next day.
- Unconnected cards: `elsewhere` `acc-1` −200.00 `05100000` (Pluggy label, no partner: **counts**, Q3/AC3) and `elsewhere-2` `acc-3` −80.00 `05000000` (no partner: counts).
- `groceries` `acc-1` −100.00 `11000000`; `salary` `acc-1` +5_000.00 `01000000`. October: `groceries-oct` −50.00 only.
- Bills for `acc-2` and `acc-4` such that every November card row lands on November's bill.

Assertions, for each `cardsBy` in `["bill", "date"]` × each `groupBy` in `GROUP_BY` (all six): `spent` = `"680.00"` (300 + 200 + 80 + 100), `received` = `"5030.00"`, Σ groups' `spent` = `spent`, Σ groups' `received` = `received`, Σ `count` = row count. `groupBy: "account"`: `acc-1` spent `"300.00"` (`elsewhere` and `groceries`), `acc-5` spent `"0.00"` with `count: 1`, `acc-4` received `"0.00"`. `groupBy: "category"`: the `05000000` group's `spent` = `"280.00"` (the two unpaired payments only) and its `received` = `"0.00"`. `compareSpending` October vs November, both `cardsBy`: each period's `spent` equals its own `summarizeTransactions`, and `change` is the difference. Red on `origin/main` (spent there is 900.00 and received 5600.00: write it first and watch both figures fail).

**AT2 (integration, tool handlers over the real in-memory reader): "The request's filters never hide the partner, the period edge pairs across months, and the subcategory lower bound and the match preview agree with the totals."** New `tests/mcp/tools/bill-payments.test.ts` on `cardSpendingDeps` (checking `acc-1`, cards `card-1`/`card-2`, all on `conn-1`), plus a second checking account on `conn-2` for the cross-bank case where needed:
- A paired debit (`acc-1` −250.00 `05000000`, partner `card-1` +250.00) contributes `"0.00"` to `spent` in `summarizeTransactions` with each of: `accountType: "BANK"`; `accountSubtype: "CHECKING_ACCOUNT"`; `categories: ["05000000"]`; `search: "<its description word>"`; `minAmount`/`maxAmount` around it; `match: { any: [{ accountType: "BANK", text: "<word>" }] }`. An unpaired debit in the same request still counts.
- Period edge: debit on `2026-11-30`, credit on `2026-12-01`. November's summary has the debit out of `spent`, December's has the credit out of `received`, in both `cardsBy` modes.
- Out of window: a pair 4 days apart counts on both sides. A pair 1 cent apart counts on both sides.
- Future: a debit dated after the clock is reported in `upcoming`, never paired, and its would-be partner counts.
- `groupBy: "subcategory"` with `categories: ["05100000"]`: `withoutSubcategory`'s `05000000` entry has `spent` that excludes the paired debit and includes an unpaired `05000000` debit.
- `previewSpendingGroup` with `match: { any: [{ accountType: "BANK", text: "<word>" }] }` covering the paired debit and an unpaired one: the month's `spent`, `rules[0].spentCents` (as serialized), and the `topCounterparties` entry for the paired row all exclude it, and the paired row still counts in `rules[0].count`.
- Description sentences: present, no old tool name.

**AT3 (integration, real SQLite store + real CategoryWriter): "A correction moves only the corrected row: its partner stays out, and a hand correction to credit card payment still excludes."** New `tests/storage/bill-payments.test.ts`, real files under `tmpdir()` (`openDatabases`, `createTransactionStore`, `createCategoryWriter`; pattern `tests/storage/subcategories.test.ts`), results through `aggregate(readSpendingPeriod({ reader: store, input: RANGE, accounts, cycles: null, today }).rows, today)`:
- Uncorrected pair (`debit` bank −300.00 `05000000` with a document, `credit` card +300.00 `05060000`): spent 0, received 0.
- `setCategory(["debit"], "11000000")` → `debit` counts in `spent` and in the `11000000` group; `credit` stays out of `received` (Q4). **Red on `origin/main`** only for the credit half; the debit half shows the correction wins.
- `setCategory(["credit"], "01000000")` → `credit` counts in `received`, `debit` stays out.
- `setCounterpartyCategory(<debit's document>, "11000000")` → same as the row correction (counterparty rules are manual too).
- `setCategory(["debit"], "04000000")` → still out (follows the correction).
- Unpaired checking debit with Pluggy `05100000` → counts (Q3); after `setCategory([id], "05100000")` → out (a hand correction to the label excludes).
- Unpaired card credit with Pluggy `05100000` → out (card side keeps the label); unpaired card credit `05060000` → counts in `received` (Q5, out of scope, pinned so a later change is deliberate).

**AT4 (core, pure): "Pairing follows the stated rules: exact amount, three days, one to one, same bank first, then closest, then id, whatever the input order; the totals exclude a pair and the label alone no longer excludes a checking debit."** New `tests/core/bill-payment.test.ts` through `pairBillPayments`/`markBillPayments`/`billPaymentWindow`, plus a table in `tests/core/self-transfer.test.ts` (append) and `tests/core/aggregate.test.ts` (append):
- Table: 0, 1, 3 days apart pair (both directions of the gap); 4 days don't; 1 cent off doesn't; debit on a card or credit on a checking account doesn't; `INVESTMENT`/`LOAN` rows don't; zero amounts don't; future-dated sides don't.
- One to one: two debits for one credit → one pair, the same-connection debit wins even when the cross-bank one is closer in days; two same-connection debits → the closer wins; equal distance → the lower debit id; two credits for one debit → the lower credit id at equal distance. Every case asserted on all permutations of the input (`[rows, rows.reverse(), shuffled-by-fixed-order]`) giving the same set.
- Cross-bank pairs when it is the only candidate. A credit already used cannot pair twice (three debits, two credits → two pairs).
- `markBillPayments` keeps order and length, keeps `billMonth`, stamps only paired ids, and stamps a paired row even when its category was corrected (Q4 is decided by `RULES`, not by the matcher).
- `billPaymentWindow`: `[]` → `null`; rows dated `2026-11-01..2026-11-30` → `2026-10-26..2026-12-06`.
- `isExcludedTransfer`: `04000000` out; card-side `05100000` (either sign) out; checking credit `05100000` out; checking debit Pluggy/snapshot/mcc `05100000` **not** out; checking debit override or counterparty `05100000` out; `05000000` not out.
- `aggregate`: a stamped pair is out of `spent`/`received` but in its groups' `total`/`count`; a stamped pot row is `saved` (pot rule first); a stamped `03000000` row is excluded, not saved; a stamped row whose `categorySrc` is `override` follows the sign.

**AT5 (regression, the other callers of the label): "Recurring payments, bill rows and the bill summary behave exactly as before."** `isSelfTransfer` is unchanged and its existing cases in `tests/core/self-transfer.test.ts` stay as they are. Append one pin: an uncorrected checking debit with Pluggy `05100000` and no partner is still `isSelfTransfer === true`. These files must pass with **zero edits**: `tests/core/recurring-payments.test.ts` (`:318`, unpaired `CARD BILL` debits left out of recurrences), `tests/mcp/tools/recurring-payments.test.ts` (`:120`, `PAGAMENTO FATURA` on `bank1` left out), `tests/core/bill-rows.test.ts`, `tests/mcp/tools/bills.test.ts`. Check: `git diff origin/main -- tests/core/recurring-payments.test.ts tests/mcp/tools/recurring-payments.test.ts tests/core/bill-rows.test.ts tests/mcp/tools/bills.test.ts` is empty, and `git diff origin/main -- tests/core/self-transfer.test.ts` only adds lines.

---

## Implementation order (TDD)

**Step 0:** `git fetch origin && git log --oneline origin/main -5`. Expect `f8ceaef` (or later). If #45 has merged meanwhile (it shouldn't; #43 goes first), `git rebase origin/main` while the branch is empty and apply "Sibling notes". Baseline: `npm test` → 1965 pass, 0 fail (or the new baseline).

**Commit 1:**
1. AT1 and AT3 written first; run them on the unchanged code and confirm they are red for the stated reasons (spent 1100.00 / received 5600.00 in AT1; the partner-credit half of AT3).
2. AT4 (core) red → `bill-payment.ts` → green.
3. `isExcludedTransfer` + `CountedTransaction.billPayment` + the `RULES` line → AT4's aggregate part green.
4. `withBillPayments` + `readSpendingPeriod`'s `read` → AT1, AT3, most of AT2 green. Run the full suite: fix every Q3 fixture per Design §6, never the rule.
5. `preview-spending-group.ts` diagnostics → AT2's preview case green.
6. Descriptions → AT2's description case green. `humanizer` over the two sentences.
7. AT5 checks (the `git diff` above). Plan copy `docs/plans/2026-12-16-card-bill-payments-plan.md` (sanitized).
8. CI sequence → `fix: leave a card bill payment out of the totals when it matches the connected card's credit`. Body: the rule (exact amount, ±3 days, one to one, tie-break), the Q3 behaviour change for checking debits Pluggy labelled `05100000` with no connected card, the Q4 partner behaviour, the preview diagnostics, and the list of fixtures that gained a card partner.

**Commit 2:** ADR-0018, ADR index row, README sentence; `humanizer` over the prose → CI sequence → `docs: record how a card bill payment is recognised` (body: `Closes #43`).

**Live AC check (after commit 1, before the Finish Line; nothing committed).** All in a temporary directory outside the repo, deleted afterwards. Prints counts, booleans and percentages only.
1. Expected figures from the intake probes: re-run them and record how many labelled payment debits have exactly one candidate. The intake found that every labelled payment debit in the window had exactly one candidate, on the same day or one day apart.
2. A throwaway MCP client (pattern of #50's live check): spawn `node src/bin/cata-centavo.ts` through the SDK's `StdioClientTransport` with a fresh `XDG_CACHE_HOME` (rebuilt from Pluggy) and an `XDG_DATA_HOME` holding a copy of the real `data.db` if one exists, so corrections apply and the real file is never written). Over `2025-12-01..2026-11-30`:
   - AC1: for each `cardsBy` × each `groupBy`, `summarizeTransactions` with `accountType: "BANK"` and `search: "FATURA"` → print `spent === "0.00"`, the row count (compare with the probe's count), and whether the groups add up. Also print the same with `match: { any: [{ accountType: "BANK", text: "FATURA" }] }`.
   - AC2: `accountType: "CREDIT"`, `search: "AUTOM"` → `received === "0.00"` and the count (compare with the probe).
   - Q3 safety: `accountType: "BANK"`, `categories: ["05100000"]` → `spent === "0.00"` (every labelled debit paired). If false, print how many rows count and **stop and report**: a labelled debit lost its partner.
   - compare: `compareSpending` 2026-10 vs 2026-11, both `cardsBy` → `periodA.spent`/`periodB.spent` equal their summaries (booleans).
   - Preview: `previewSpendingGroup` with the AC1 `match` → every month's `spent === "0.00"` and `rules[0].spentCents === 0` (booleans).
   - Effect: the percentage drop of the 12-month unfiltered `spent` and `received` versus the same calls against `origin/main` (run from a temporary worktree of `origin/main`, removed afterwards). Percentages only.
   - AC3/AC4 cannot be shown on the live data (no unconnected-card payment in the window; no correction on these rows). Report them as covered by AT1/AT3.
   If the live check disagrees with the ATs, stop and report.

## Sibling notes

- **#54/#48 (merged):** handled in this PR (Design §4). Its `match` is ignored by the candidate read by construction (the filter is built from scratch), and AT2 pins it.
- **#45 (spending groups, merges after #43):** it adds a `group` filter to the same tools and reads totals through the summarize rules. Nothing to do here beyond: (a) the candidate read ignores any filter field by construction, so `group` cannot hide a partner; (b) description edits are one appended sentence after the exclusion sentence, so #45 rebases with a local, textual conflict at most; (c) the new ATs live in new files; the shared test files only get fixture additions (Design §6); (d) `docs/adr/README.md` gets one appended row (0018); #45's ADR numbers come after it. Write this into the PR body as a heads-up for #45: "group totals read `readSpendingPeriod`/`classify`, so they inherit the bill-payment exclusion; any path that totals rows outside `readSpendingPeriod` must call `withBillPayments`".

## Risks (specific)

- **Q3 changes figures for unpaired labelled debits.** A user whose card isn't connected now sees those payments as spending. That's intended, and called out in the ADR, the README and the PR body. On Marcus's data every labelled debit in the window is paired, and the live check's Q3 safety line proves it.
- **Coincidental pairs.** A refund or a PIX of exactly the same amount within three days of a card credit is hidden. The probe found a couple of such pairs in a year, and every one was a real payment. The same-connection-first tie-break limits damage when a real payment competes.
- **Period-edge stability.** Pairing is computed per read over a window ±6 days around the returned rows. A chain of three or more rivals across an edge could pair differently in two adjacent periods. That needs three equal amounts within nine days across two banks; documented, not handled.
- **Extra reads.** One candidate read per `read` call (≤ 2 per period, 2 periods in compare, 7 months + 1 diagnostics in the preview). They are indexed range reads on a local SQLite cache; watch the suite time. If a test gets visibly slower, cache the candidate read per period inside `readSpendingPeriod`, never in a module-level cache.
- **Order of `RULES` is behaviour.** Pot before bill payment before own transfer before investment. AT4 pins each adjacency.
- **The preview zip by index** relies on `markBillPayments` keeping order and length, which AT4 asserts.
- **Line budgets:** `aggregate.ts` +4, `self-transfer.ts` +15, `spending-period.ts` +25, `preview-spending-group.ts` +2, new `bill-payment.ts` ~90. All far under 500. No file is split.

## Not in scope

Card credits with no checking debit (bill paid from an unconnected account, Q5: a follow-up issue); partial or split payments; `Bill.payments` storage; recurring payments, bill summary and bill rows (they keep `isSelfTransfer`); showing a `billPayment` marker in `listTransactions`/`getTransactionDetails`; mutation testing (not run unless Marcus asks); `CHANGELOG.md` (written at release); anything under `.github/workflows/`; CACHE/DATA migrations.

## Own calls (not covered by Marcus's decisions)

- Candidate window is twice the match window (±6 days) around the returned rows, so the one-to-one choice sees each partner's rivals.
- The narrower Q3 predicate (`isExcludedTransfer`) leaves the label in force for checking-account **credits** and card-side rows of either sign. Q3 named only checking debits.
- Rows dated after today are never candidates, on either side.
- Only `BANK` and `CREDIT` accounts feed the candidate read; investment and loan rows can't pair.
- The partner of a corrected row stays paired because the matcher ignores categories entirely. That is how Q4's "partner stays excluded" is implemented.
- Fixture policy for Q3 (Design §6), including moving `card-bill-2`'s ADR-0011 snapshot test to the card side.
- One ADR (0018). The Q3 narrowing is part of the same decision, so no 0019.
- No new tool output field.

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket move. Run every step in order without asking.

Base branch: `origin/main` · Branch: `fix/43-card-bill-payments` · Ticket: GitHub issue `#43` (MarcusXavierr/cata-centavo; no project-board step)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created or modified. Nothing else.

Working directory: the branch's checkout. User rule: tests **and** linter before **every** commit (both commits, and any fix commit), in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

### Basic Package
1. **Tests:** first the related files: `node --test tests/core/bill-payment.test.ts tests/core/self-transfer.test.ts tests/core/aggregate.test.ts tests/core/compare-spending.test.ts tests/core/recurring-payments.test.ts tests/core/bill-rows.test.ts tests/core/subcategory-coverage.test.ts tests/core/match-preview.test.ts tests/storage/bill-payments.test.ts tests/storage/subcategories.test.ts tests/mcp/bill-payments.test.ts tests/mcp/tools/bill-payments.test.ts tests/mcp/tools/transactions.test.ts tests/mcp/tools/compare-spending.test.ts tests/mcp/tools/preview-spending-group.test.ts tests/mcp/tools/recurring-payments.test.ts tests/mcp/tools/bills.test.ts tests/mcp/subcategories.test.ts tests/mcp/match.test.ts tests/mcp/saved.test.ts tests/mcp/server.test.ts`. Then the full suite as CI runs it: `npm test`, checking that the summary reports more than zero tests and `fail 0`. All pass, count above the 1965 baseline (or the post-rebase baseline).
2. **Lint / format:** `npm run lint` (CI's `eslint src tests`; the user rule wants the full CI step). While iterating: `npx eslint <changed .ts files> --format ./tools/eslint-formatter-agent.js`. Errors fail (`local/complexity-ceiling` included). Warnings in changed files are sensors: `max-lines` is 500 (ADR-0017), so **do not split a file for size**; keep functions under 50 lines / complexity 6, no ternaries. CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps` (`src/core/` imports nothing from storage/mcp/pluggy; `bill-payment.ts` is not an orphan; `self-transfer.ts` → `category-source.ts` makes no cycle). Fix every error in code, never with ignores or baselines.
   - N/A: `npm run build` and the `floor` job (build steps); `npm run coverage` (a report); mutation testing (not run unless Marcus asks).

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm the problem is real, comes from this branch, and that the fix respects the project's rules (CLAUDE.md, ADR-0002, ADR-0006, ADR-0010, ADR-0011, ADR-0013, ADR-0016, ADR-0018, the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread. Reject any finding that undoes a decision (43-Q1…Q5 or the table above), and cite it. Examples: "use description text", "allow a cent of tolerance", "let the label keep excluding unpaired checking debits", "release the partner on correction", "honour the user's filters in the candidate read", "split the file".

Before staging any committed doc (`docs/plans/2026-12-16-card-bill-payments-plan.md`, ADR-0018, README): check for local paths and harness notes and rewrite any hit generically; no amount from the issue or the probes; the old tool name must not appear in the diff (only the `Bank` interface method of that name may). Added lines containing `***` (masked text) are a stop: `git diff --staged | grep -n '^+.*\*\*\*'` must be empty except intentional Markdown. The AT5 check: `git diff origin/main -- tests/core/recurring-payments.test.ts tests/mcp/tools/recurring-payments.test.ts tests/core/bill-rows.test.ts tests/mcp/tools/bills.test.ts` is empty.

4. **Implementation review:** stage the changed files by name (never `git add -A` / `.`). Run `flagrare:implementation-review`, covering each reviewer role. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit the feature:** two commits (Conventional Commits, as in `git log`), each preceded by a green Basic Package. If the work arrived in one pass, split it by staging files by name (never `git stash pop`; to test commit 1's tree alone, use a temporary `git worktree add` of HEAD after committing it, or a patch file of the docs, never the shared stash):
   - **Commit 1:** `fix: leave a card bill payment out of the totals when it matches the connected card's credit` (body per Implementation order). Files: `src/core/bill-payment.ts` (new), `src/core/self-transfer.ts`, `src/core/aggregate.ts`, `src/mcp/tools/spending-period.ts`, `src/mcp/tools/preview-spending-group.ts`, `src/mcp/tools/transactions.ts`, `src/mcp/tools/compare-spending.ts` (description sentences), `src/core/contracts.ts` only if `tsc` required the `FlaggedTransaction` type change, `tests/core/bill-payment.test.ts` (new), `tests/storage/bill-payments.test.ts` (new), `tests/mcp/bill-payments.test.ts` (new), `tests/mcp/tools/bill-payments.test.ts` (new), `tests/core/self-transfer.test.ts`, `tests/core/aggregate.test.ts`, the Q3 fixtures of Design §6 (`tests/mcp/server.test.ts`, `tests/mcp/tools/transactions.test.ts`, `tests/mcp/tools/compare-spending.test.ts`, `tests/mcp/subcategories.test.ts`, `tests/storage/subcategories.test.ts`, `tests/mcp/match.test.ts`, `tests/mcp/tools/preview-spending-group.test.ts`, any other listed in the body), `docs/plans/2026-12-16-card-bill-payments-plan.md`.
   - **Commit 2:** `docs: record how a card bill payment is recognised` (body: `Closes #43`). Files: `docs/adr/0018-recognise-card-bill-payments-by-matching-the-connected-card.md`, `docs/adr/README.md`, `README.md`.
   - Never stage `CHANGELOG.md`, `.github/workflows/`, the probe or live-check scripts, or anything outside these lists without a reason in the report.
5. **Bug review:** load `skill_view(name="plan-finish-line", file_path="reviewer-brief.md")` and run its brief against `git diff origin/main...HEAD`, split into file groups per the brief's size table (core / mcp / tests / docs), without consulting this plan or the issue.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** `git push -u fork HEAD` (remote `fork` = `https://github.com/marcusxavier-scrumlaunch/cata-centavo.git`). Then `flagrare:open-pr` as a cross-repo PR shaped like the recent ones (`gh pr view 53 --repo MarcusXavierr/cata-centavo --json body`): body in a file outside the repo (Summary / Code / Testing, humanized, no sandbox paths, no personal amounts), containing `Closes #43` and mentioning: the matching rule (exact amount, ±3 days, one to one, same bank → closest → id); that the candidate read ignores every filter (`match` included, and #45's `group` by construction); the Q3 behaviour change for checking debits Pluggy labelled `05100000` with no connected card, and that recurring payments and the bill summary keep the label; Q4 (only the corrected row moves); the preview diagnostics now agree with the totals; card credits from unconnected accounts left for the follow-up issue; the live check's outcome in booleans/percentages; ADR-0018; the heads-up for #45 (Sibling notes). Then `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:fix/43-card-bill-payments --title "fix: leave card bill payments out of spending by matching them to the connected card" --body-file <body file>`. If the push is refused, stop after the local commits and report the exact commands.
9. **Ticket:** no board step. Confirm the PR body contains `Closes #43` and record it in the report.
10. **Post-PR verification:** with `N` = the new PR number, `gh pr view N --repo MarcusXavierr/cata-centavo --json closingIssuesReferences,mergeable,statusCheckRollup`. Expect `closingIssuesReferences` to include issue 43 (if empty, fix the body with `gh pr edit N --repo MarcusXavierr/cata-centavo --body-file <body file>` and re-check) and `mergeable` to be `MERGEABLE`. `CONFLICTING` means a sibling landed: rebase per "Sibling notes", re-run the Basic Package, `git push --force-with-lease fork HEAD`, re-check. Wait for checks (`gh pr checks N --repo MarcusXavierr/cata-centavo --watch`). A red check from this branch gets fixed (Basic Package → `fix:` commit → push). A check also red on `origin/main` is reported, not fixed.

Final report: PR URL, `Closes #43` present, `closingIssuesReferences`/`mergeable`/checks state from step 10, live AC check outcome (booleans/counts/percentages only), the fixtures that gained a card partner, each review finding applied or rejected with its reason, every `N/A` and fallback.
