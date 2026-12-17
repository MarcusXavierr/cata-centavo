# Money set aside counts as saved, not as spending or income. Implementation plan (#50)

**Goal:** `classify` gets a fourth outcome, **saved**. A row is saved when its *resolved* category is Investimentos (`03000000`, any subcategory except `03060000` interest/dividends), or when Pluggy tags it with `operationType = TRANSFERENCIA_SALDO_RESERVADO` (a savings-pot deposit or withdrawal, any bank). Saved rows leave `spent` and `received` and are reported as `saved: { deposited, withdrawn, net }` at the top level and in every group of `summarizeTransactions`, and in each period of `compareSpending`, only when something was set aside. A manual correction moves a row in or out. Two ADRs: 0013 (accepted, the rule) and 0014 (proposed, interest and dividends stay income).

**Inputs:** issue #50 (= `docs/backlog/16-money-set-aside-counts-as-spending.md`), the intake brief, Marcus's final decisions 50-Q1…Q4 (table below), and #43's backlog doc (`15-card-bill-payments-count-as-spending.md`), which builds on this. Branch `fix/50-money-set-aside`, from `origin/main`.

**Runtime:** Node 26, the default `node`. A test run that prints `tests 0` executed nothing and is a failure. Live Pluggy calls happen only in two throwaway checks (the signal verification and the live AC check), which live outside the repo and print anonymised counts/booleans only. Every test uses synthetic rows with generic descriptions and invented amounts, never the amounts quoted in the issue.

**Naming:** the totals tool is `summarizeTransactions`. The old name (`get` + `Transactions` as one word) must not appear anywhere this branch touches.


---

## Decisions in force (Marcus, final)

| # | Decision |
|---|---|
| 50-Q1 = B | Recognise savings-pot rows by Pluggy `operationType = TRANSFERENCIA_SALDO_RESERVADO`, any bank. Add the field to the wire schema (shape validated), map it, store it in a new `cache.db` column `operation_type`, bump the CACHE migration (policy `rebuild`: dropped and refetched on next open; `data.db` untouched). **No description-text fallback** (rejected as a hack). Direction from the row's sign. Verified live (signal verification below). |
| Investimentos | Resolved category `03000000` (any subcategory) is saved unless the resolved subcategory is `03060000` (interest/dividends stay income). |
| 50-Q2 = A | Pot rows are saved **before** the self-transfer exclusion (a pot withdrawal Pluggy files as `04000000`, or the identity branch resolves to `04000000`, goes into `saved.withdrawn`), **unless** the row's category came from a manual correction (`categorySrc` `override` or `counterparty`): then the corrected category decides through the normal rules. New `isManualCategory` helper, reusable by #43. ADR-0013 explains it. |
| 50-Q3 = A | `saved: { deposited, withdrawn, net }`, `net = deposited − withdrawn`, decimal strings, `deposited`/`withdrawn` non-negative. Present only when `deposited` or `withdrawn` is non-zero: top level, each group (including "Outros"), each `compareSpending` period. Same convention as `upcoming`. Both tool descriptions say `saved` is money the user kept, not spending, and that it is omitted when zero. |
| 50-Q4 = A | `compareSpending` carries `saved` per period only. Its groups, `change` and `changePercent` stay spending-only (ADR-0006). |
| Shape of the PR | One PR, three commits (below), each green on the full CI sequence on its own. `classify(row, today)` keeps its signature; `Classification` is exported so #43 can add its exclusion via a pre-pass flag. |
| ADRs | Pre-assigned **0013** (accepted, refines 0002 and 0006) and **0014** (`proposed`). Never another number. Accepted ADRs are never edited. |

## What exploration established (grounding)

- **The rule today.** `src/core/aggregate.ts:65` `classify(row, today)` (private): `upcoming` (date > today) → `excluded` (`isSelfTransfer`) → `spent` (< 0) / `received` (> 0) / `zero`. Its only caller is `groupRows` (`:99`), which feeds `aggregate` (summarize), `compareSpending` (`src/core/compare-spending.ts:75-76`) and `subcategoryGaps` (`src/core/subcategory-coverage.ts`, reads only `spentCents`, so saved rows drop out of the gaps by themselves). `type Classification` (`:62`) is not exported.
- **Accumulation is duplicated.** `addToGroup` (`:140`) and `addToTotals` (`:158`) repeat the spent/received branches; `GroupState` (`src/core/group-cap.ts:31`) holds `spentCents/receivedCents/totalCents`; `toOthersGroup` sums those three fields (`group-cap.ts:69-70`) and `moneyOf` copies them into `GroupMoney`. Adding two signed saved branches to each function crosses the `complexity` 6 sensor, so the money rules get consolidated (Design).
- **Self-transfer.** `src/core/self-transfer.ts`: `category === "04000000" || subcategory === "05100000"`, on the resolved category. Other callers (`bill-rows.ts`, `recurring-payments.ts`, `bill-summary-format.ts`) don't change.
- **Provenance.** `DerivedTransaction = Transaction & ResolvedCategory` (`category`, `categorySrc`, `subcategory`); `CategorySource` = `override | counterparty | identity | pluggy | learned | mcc` (`src/core/category-source.ts`). The `counterparty` branch reads only `origin = 'manual'` rules (`src/storage/category-sql.ts:32`), learned ones report `learned`. So "manual" = `override` or `counterparty`, exactly.
- **Taxonomy under 03.** `03010000`–`03070000` are leaves (`src/core/taxonomy-tree.ts:50-57`); `03060000` has no children, so `subcategory !== "03060000"` is the whole exception.
- **Wire and mapper.** `TRANSACTION` (`src/pluggy/wire.ts`, 179 code lines) has no `operationType`; `toTransaction` (`src/pluggy/transaction-mapper.ts`, 139) ignores it. `Transaction` (`src/core/transaction.ts`) has no such field. Storage: `TRANSACTION_COLUMNS` + upsert `SET` list (`src/storage/transactions.ts:11-50`, 236 code lines: +2 is fine, no split), `rowToTransaction`/`transactionValues` (`src/storage/transaction-row.ts`; `transactionValues` must keep the same order as `TRANSACTION_COLUMNS`). Latest CACHE migration is `to: 5` (`src/storage/migrations.ts`); `tests/storage/migrations.test.ts:67` and `:118` pin `[4, 5]` and `5`.
- **Rebuild refetches.** A rebuild drops `transactions` and `transaction_sync`, so the next load walks every account again and the new column fills in without user action. Without a bump, an account whose `lastUpdatedAt` hasn't moved would keep `operation_type` NULL forever: the bump is required, not cosmetic.
- **Output.** `src/mcp/tools/transactions-format.ts` `formatResponse` / `formatGroup` / `upcomingField` (spread-or-nothing pattern); `src/mcp/tools/compare-spending-format.ts` `serializePeriod` (has its own `upcomingField` copy, imports `formatCards`, `KEY_FIELDS`, `labelOf` from `transactions-format.ts`). `prune()` drops `null`; the spread-or-nothing pattern means no key at all.
- **Tests and fakes.** `tests/fakes/transaction-builder.ts` `tx()`/`derived()`; `fakeSource` = real in-memory SQLite behind the real reader, fed core `Transaction`s (`tests/fakes/fake-bank.ts`); `tests/storage/owner-privacy.test.ts` is the full-stack harness from Pluggy JSON (`fakeFetch` → `createPluggyClient` → real cache files → reader), with the owner-identity fakes (`tests/fakes/pluggy-identity.ts`). The compare/summarize equivalence lives in `tests/mcp/tools/compare-spending.test.ts:304-330` (#41 block, both `cardsBy`). `tests/mcp/server.test.ts:413` deep-equals periods; since `saved` is absent when zero it keeps passing untouched.
- **Live probe, run while planning** (full history of every configured account, counts only): 18 of 18 pot rows carry `TRANSFERENCIA_SALDO_RESERVADO`, no other row does, and no `operationType` value is a non-string. One of the pot withdrawals is already filed by Pluggy as `04000000`. `operationType` also appears on card rows (`PAGAMENTO`, `PAGAMENTO_FATURA`, `TARIFA`, …), which #43 may want. Nubank caixinhas arrive as `APLICACAO`/`RESGATE` with category `03000000` (`RESGATE_APLIC_FINANCEIRA`) and are caught by the Investimentos rule, not by the code.

---

## Design

### Commit 1: the cache keeps Pluggy's operation code

- **`src/pluggy/wire.ts`:** `TRANSACTION` gains `operationType: z.string().nullish()`, next to `status`. A non-string fails the page like any other field we read (the shape is validated, since it now decides money). Unknown *values* are fine: it's an open Open Finance vocabulary, so no enum.
- **`src/core/transaction.ts`:** `Transaction` gains `readonly operationType: string | null` with a docblock: the Open Finance operation code Pluggy relays (`PIX`, `TRANSFERENCIA_SALDO_RESERVADO`, …), verbatim, absent on many rows; read by rules and never shown as is.
- **`src/pluggy/transaction-mapper.ts`:** `operationType: wire.operationType ?? null` in `toTransaction`. No normalisation (exact code match is the point).
- **Storage.** `src/storage/migrations.ts`: new entry `{ to: 6, up: "ALTER TABLE transactions ADD COLUMN operation_type TEXT;" }`, and the docblock's bump list gains "**Bump `to` when the mapper starts reading a new field**: rows already cached never get it otherwise." `src/storage/transactions.ts`: `"operation_type"` appended to `TRANSACTION_COLUMNS` (after `top_category_id`) and `operation_type = excluded.operation_type` to the upsert. `src/storage/transaction-row.ts`: `operationType: nullableString(row["operation_type"])` in `rowToTransaction`; `row.operationType` appended to `transactionValues` after `topCategoryFor(row, log)`, matching the column order.
- **Fakes and literals:** `tx()` defaults `operationType: null`. Every hand-written `Transaction` literal `tsc` flags (fixtures under `tests/fixtures/`, `tests/pluggy/mapper.test.ts`, `tests/storage/transactions.test.ts`, …) gains `operationType: null`; nothing else in them changes.
- **Tests:** `tests/pluggy/mapper.test.ts` "extracts the detail fields" table gains `operationType` present → kept verbatim, absent/null → `null`. `tests/pluggy/wire.test.ts`: a row with `operationType: 42` is rejected; absent and `null` parse. `tests/storage/migrations.test.ts`: the pinned versions become `[5, 6]` and `6`; a fresh cache has the `operation_type` column; "rebuilds a cache stamped at 5" (no rows, no sync stamps). `tests/storage/transactions.test.ts`: `operationType` round-trips through insert → `query`/`byIds`, and an upsert overwrites it.
- Also in commit 1: the sanitised plan copy.

### Commit 2: saved, in classify, the totals and both tools

- **New `src/core/money-kept.ts`** (molded on `self-transfer.ts`: pure predicates over `DerivedTransaction`, a docblock explaining the rule and pointing at ADR-0013):
  - `SAVINGS_POT_OPERATIONS: ReadonlySet<string> = new Set(["TRANSFERENCIA_SALDO_RESERVADO"])`. A `Set`, never a plain object indexed by a wire string. Adding a code is a data change.
  - `isSavingsPot(row)`: `row.operationType !== null && SAVINGS_POT_OPERATIONS.has(row.operationType)`.
  - `isInvestment(row)`: `row.category === "03000000" && row.subcategory !== "03060000"`.
- **`src/core/category-source.ts`:** `isManualCategory(row: Pick<ResolvedCategory, "categorySrc">): boolean` = `categorySrc` ∈ `{override, counterparty}` (a `ReadonlySet<CategorySource>`; `null` → false). Docblock: a correction the user made, by row or by counterparty, wins over anything derived from the row itself (used by #50's pot rule and #43's bill-payment match).
- **`src/core/aggregate.ts`, the rule as an ordered table (Chain of Responsibility as data):**
  ```ts
  export type Classification = "upcoming" | "saved" | "excluded" | "spent" | "received" | "zero";
  /** First match wins, after the date check and before the sign. Order is the decision (ADR-0013). */
  const RULES: readonly { readonly applies: (row: DerivedTransaction) => boolean; readonly outcome: Classification }[] = [
    { applies: (row) => isSavingsPot(row) && !isManualCategory(row), outcome: "saved" },
    { applies: isSelfTransfer, outcome: "excluded" },
    { applies: isInvestment, outcome: "saved" },
  ];
  ```
  `classify(row, today)` keeps its signature: `upcoming` if future-dated, else the first matching rule's outcome, else the sign fallback (`spent`/`received`/`zero`, existing Stryker comments kept). #43 appends `{ applies: (row) => row.billPayment === true && !isManualCategory(row), outcome: "excluded" }` (flag stamped by a pre-pass in `spending-period.ts`) without touching the function. Keep `classify` itself unexported; `Classification` is exported.
- **One money accumulator for groups and totals.** `GroupState` (and `GroupMoney`) gain `savedDepositedCents` and `savedWithdrawnCents`. In `aggregate.ts`, replace the duplicated branches with one `addMoney(money, row, classification)` used by both `addToGroup` and `addToTotals`, driven by a `Map<Classification, (money, amountCents) => void>` (`spent` subtracts, `received` adds, `saved` → `addSaved`, which puts `−amount` into deposited when negative and `amount` into withdrawn when positive; `upcoming`/`excluded`/`zero` add nothing to money). `addToTotals` keeps its own `upcoming` count. Every function stays under complexity 6. `totalCents` is unchanged (signed sum of every row), so `byMagnitude`/`bySpending` orderings don't move.
  - `group-cap.ts`: `toOthersGroup` sums the two new fields too (`sum` widened to the five money fields); `moneyOf` copies them.
  - `Aggregate` and `GroupedRows` gain `saved: { readonly depositedCents: number; readonly withdrawnCents: number }` next to `upcoming`.
  - Invariant: Σ groups' saved = top-level saved, on every axis, including "Outros".
- **`src/core/compare-spending.ts`:** `PeriodSpending` gains `saved` (copied from `GroupedRows`). `changeCents`, `changes`, the `spentA > 0 || spentB > 0` filter and the "Outros" fold stay spending-only, so a group that only saved money doesn't appear in the comparison's groups (Q4).
- **Wire.** `transactions-format.ts` exports `savedField(saved)`: `{}` when both are zero, else `{ saved: { deposited: toDecimal(d), withdrawn: toDecimal(w), net: toDecimal(d − w) } }`. Spread after `received` in `formatResponse` and in `formatGroup`'s `money` (keyed and "Outros" alike), and after `spentPerDay` in `serializePeriod` (imported from `transactions-format.ts`, which `compare-spending-format.ts` already imports from).
- **Descriptions** (one new sentence group each, inserted right after the existing "Transfers between the user's own accounts…" / "Only spending is compared…" sentence, existing sentences untouched, so #48's rebase is a local conflict at most; humanize):
  - `summarizeTransactions`: "Money the user set aside is reported apart, as `saved` with `deposited`, `withdrawn` and `net` (deposited minus withdrawn): money put into or taken out of investments (category `03000000`) and savings pots. It is money the user kept, not spending or income, so never add it to `spent` or `received`. Interest and dividends (`03060000`) still count as `received`. `saved` appears at the top level and in each group, and is omitted when nothing was set aside."
  - `compareSpending`: "Each range also carries `saved` (`deposited`, `withdrawn`, `net`), the money set aside in investments and savings pots, which is not spending and is omitted when nothing was set aside. The groups and `change` compare spending only."
- **Sizes after the change (code lines):** `aggregate.ts` ~160 → ~175, `group-cap.ts` ~71 → ~75, `compare-spending.ts` ~157 → ~160, `transactions-format.ts` ~118 → ~128, `compare-spending-format.ts` ~66 → ~68. All well under 250.

### Commit 3: ADRs and README

- **`docs/adr/0013-count-money-set-aside-as-saved.md`** (MADR default template, `status: accepted`, `date: 2026-12-16`, `decision-makers: Marcus Xavier`). Title: "Count money set aside as saved, apart from spending and income (refines 0002 and 0006)". Context: the issue, with the shape of the problem in words (an investment contribution was the largest "expense" of a month; pots added to both `spent` and `received`), no personal amounts. Drivers: `classify` stays the one place for the rule (ADR-0002); compare equals two summarize calls (ADR-0006); a correction always wins; nothing recognised by bank-specific text. Decision: the fourth outcome and its precedence (`upcoming` → pot unless manual → self-transfer → Investimentos except `03060000` → sign); pot by `operationType` from a validated, cached wire field; `saved` shape and its presence rule; compare per period only. Considered options, each with its strongest argument and its cost:
  - pot by description prefix (`DINHEIRO RESERVADO`/`RETIRADO`): no migration and no `src/pluggy` change, but tied to one bank's wording, silently breaks if it changes, and doesn't cover other banks (rejected by Marcus);
  - `operationType` *or* the prefix: covers both, at the cost of B plus keeping the hack;
  - pots only when they are not a self-transfer: less special-casing, but `saved.withdrawn` understates real withdrawals (the pot withdrawal Pluggy files as `04000000` disappears);
  - pots always saved, ignoring corrections: simplest, but a correction would have no effect, which contradicts "a correction moves a row in or out";
  - exclude set-aside money like self-transfers, with no `saved` figure: smallest change, but the agent can no longer say how much was saved;
  - `saved` always present (or `"0.00"` everywhere): the agent always sees the field, but payload noise on every group and broken period equalities;
  - `savedA`/`savedB` per compare group: shows where the saving went, but complicates the join, the ordering and "Outros", and turns a spending comparison into something else.
  Consequences: Good (spending answers stop counting savings; withdrawals stop inflating income; the same rule in every tool, `groupBy`, `cardsBy`; corrections still work); Bad (upgrading drops and refetches `cache.db` once; a pot is only recognised when the bank sends the code, and today one bank does, so another bank's pot that arrives as a plain transfer still counts as spending; the Investimentos rule trusts the resolved category, so a payment Pluggy misfiles under `03` silently leaves `spent` until corrected; `03050000` (margin) and `03070000` (pension) count as saved, which is debatable; card rows under `03` count as saved; `classify` now has a rule that runs before the exclusion, so its order matters and is documented); Neutral (`subcategoryGaps` follows automatically, since it reads `spent`). Confirmation: the acceptance tests and the compare/summarize equivalence test.
- **`docs/adr/0014-interest-and-dividends-stay-income.md`** (`status: proposed`, same front matter). Title: "Keep interest and dividends in received rather than saved". Context: `03060000` is the only subcategory of Investimentos left out of `saved`; across a year these are hundreds of small credits (account yield, dividends). Options: keep them in `received` (current behaviour; they are new money, like a salary); move them into `saved` (they're returns on money already set aside and often reinvested automatically, but `received` would understate income and `saved.withdrawn` would mix returns with withdrawals); a separate `earned` figure (most precise, one more field for the agent to explain). Decision outcome: "Open. Until decided, interest and dividends count as `received` (ADR-0013)." State plainly that the choice is still open and who decides.
- **`docs/adr/README.md`:** append two rows (0013 accepted; 0014 proposed) at the end of the table, nothing else.
- **`README.md`, Categories:** one short paragraph after the own-accounts paragraph: money put into or taken out of investments and savings pots (caixinhas) is reported as saved, not as spending or income; interest and dividends still count as income; a correction moves a row in or out. **What it cannot see:** one bullet: a savings pot is only recognised when the bank marks the movement as a reserved-balance transfer (Mercado Pago does); Nubank caixinhas show up as investments and are covered; another bank's pot that arrives as an ordinary transfer still counts as spending until you correct it. Tool list untouched (hotspot with #48). Humanize.

### Design patterns

- **Chain of Responsibility as data** (`RULES` in `aggregate.ts`): the precedence that ADR-0013 records is literally the array order, the same way `BRANCHES` is the derivation order (ADR-0011). It keeps `classify` under the complexity ceiling, and #43 adds its rule as one entry without changing the signature or the function.
- **Strategy table** for money accumulation (`Map<Classification, adder>`): one place says what each outcome does to a group's money, shared by groups and totals, which removes the existing duplication instead of copying it a third time for `saved`.
- **Specification** (small named predicates `isSavingsPot`, `isInvestment`, `isManualCategory`): each rule's condition is testable alone and readable in the table; `isManualCategory` is the shared piece #43 needs.
- No pattern in the Pluggy/storage part: it is one more column through an existing pipeline.

---

## Acceptance tests (write first, red → green)

Behaviour-first against public surfaces (MCP tool calls and their JSON, the store's `query`/`byIds`, the real Pluggy client, the core's exported `aggregate`/`groupRows`/`compareSpending`). Fakes only at the Pluggy HTTP boundary and the clock. Absent keys are asserted as absent (`!("saved" in x)`), never `null`. Synthetic descriptions ("APLICACAO CDB", "RESGATE CDB", "PIX ENVIADO CORRETORA", "DINHEIRO RESERVADO META") and invented amounts. New ATs go in **new files** to stay off the `server.test.ts` hotspot.

**AT1 (e2e, assembled server): "In a month with an investment contribution, a redemption, savings-pot movements and dividends, `spent` and `received` hold only real spending and income, and `saved` shows what was set aside, in the totals, in every group and in the comparison."** New `tests/mcp/saved.test.ts`, `createServer({ source: fakeSource(...) })` over `InMemoryTransport` (pattern: `tests/mcp/subcategories.test.ts`). November checking-account rows: `invest-in` −1_234.00 (`03000000`), `invest-out` +987.65 (`03000000`, subcategory-less), `broker-pix` −400.00 (`03020000`), `dividends` +12.34 (`03060000`), `pot-in` −300.00 (`05060000`, `operationType: "TRANSFERENCIA_SALDO_RESERVADO"`), `pot-out` +100.00 (same, `05060000`), `pot-out-own` +40.00 (same code, Pluggy `04000000`), `pix-friend` −25.00 (`05060000`, `operationType: "PIX"`), `groceries` −200.00 (`11000000`), `salary` +5_000.00 (`01000000`). October: `groceries` −150.00 only.
- `summarizeTransactions` Nov: `spent: "225.00"` (groceries + pix-friend), `received: "5012.34"` (salary + dividends), `saved: { deposited: "1934.00", withdrawn: "1127.65", net: "806.35" }`.
- `groupBy: "category"`: `03000000` has `spent: "0.00"`, `received: "12.34"`, `saved: { deposited: "1634.00", withdrawn: "987.65", net: "646.35" }`; `05000000` has `spent: "25.00"` and the pot rows' saved; `04000000` has `saved.withdrawn: "40.00"`; `11000000` has no `saved` key; Σ groups' deposited/withdrawn = top level. Same sum check on `groupBy: "merchant"` (capped axis).
- October: no `saved` key at the top level.
- `compareSpending` Oct vs Nov: `periodB.saved` deep-equals Nov's `saved`; `periodA` has no `saved` key; no group carries `saved`; `change` = Nov `spent` − Oct `spent` (`"75.00"`); no `03000000` group in the comparison (it spent nothing in either period).

**AT2 (integration, real store and writer): "A correction moves a row in or out of saved: out of Investimentos counts as spending again, into Investimentos counts as saved, to interest counts as income, and a corrected pot row follows its correction."** New `tests/storage/money-kept.test.ts`, real files under `tmpdir()` (`openDatabases`), real `createCategoryWriter` + `createTransactionStore` (pattern: `tests/storage/subcategories.test.ts`), results through `aggregate(store.query(WIDE), TODAY)`:
- `invest` (−500.00, `03000000`) is saved; after `setCategory(["invest"], "11000000")` it is in `spent` and in the `11000000` group (the issue's AC4).
- `transfer` (−80.00, `05000000`) after `setCategory(["transfer"], "03020000")` is saved; `income` (+9.00, `05000000`) after `setCategory(["income"], "03060000")` is in `received`.
- `pot` (−60.00, `05060000`, pot code) is saved; after `setCategory(["pot"], "11000000")` it is spent; after `setCategory(["pot"], "04000000")` it is excluded (neither spent, received nor saved).
- `pot-doc` (+30.00, pot code, document `D`) after `setCounterpartyCategory(D, "05000000")` counts as received (the counterparty correction wins over the pot code).
- A pot row dated after `TODAY` stays in `upcoming`, not `saved`.

**AT3 (integration, from Pluggy's JSON to the totals): "A pot row tagged by Pluggy, read by the real client into a real cache, counts as saved even when it is a transfer to the owner's own CPF, and an older cache rebuilds to pick the tag up."** New `tests/storage/savings-pot-wire.test.ts` on the `owner-privacy.test.ts` harness (`fakeFetch` → `createPluggyClient` → `openDatabases` on temp files → `createTransactionReader`), with the identity fakes so the identity branch is live:
- `/v2/transactions` serves a pot deposit (`operationType: "TRANSFERENCIA_SALDO_RESERVADO"`, `05060000`, debit), a pot withdrawal whose payer is the owner's CPF (identity branch → `04000000`, `categorySrc: "identity"`), a PIX with `operationType: "PIX"` and the same category, and a row without `operationType`. After a read: `aggregate` puts both pot rows in `saved` (deposited and withdrawn), the PIX in `spent`; `byIds` shows `operationType` verbatim and `null` for the untagged row.
- Stamp the cache file at `user_version = 5` with a pot row whose `operation_type` column doesn't exist (pattern: `migrations.test.ts` `stampAt`), reopen with `CACHE_MIGRATIONS`: the file is at 6, the next read walks Pluggy again, and the pot row is saved.
- `TRANSACTION` refuses a page whose row has `operationType: 42` (`ResponseShapeError` through the client).

**AT4 (core, pure): "Classification follows the stated order on every axis: future first, then the pot unless corrected by hand, then own transfers, then Investimentos except interest, then the sign."** `tests/core/aggregate.test.ts` (extended) through `aggregate`/`groupRows`, plus `tests/core/money-kept.test.ts` and an `isManualCategory` table in `tests/core/category-source.test.ts`:
- Each `03` leaf (`03010000`–`03050000`, `03070000`) and the bare group: saved, in the right direction by sign; `03060000`: received (and spent when negative, e.g. a fee filed there).
- A card row under `03` is saved in both `cardsBy` modes (`CountedTransaction` with `billMonth`).
- Pot row: saved when `categorySrc` is `pluggy`, `identity`, `learned`, `mcc` or `null`; not via the pot rule when `override`/`counterparty` (the corrected category decides). A pot row with `amountCents: 0` adds nothing. Pot code compare is exact (`"transferencia_saldo_reservado"` and `"TRANSFERENCIA_SALDO_RESERVADO "` are not pots).
- "Outros" on the merchant axis carries the folded groups' saved; `totalCents` and group order are unchanged from today for a fixture with no saved rows (the regression proof, green before the change).
- `subcategoryGaps` ignores a saved row (its `spentCents` is 0).

**AT5 (integration, the equivalence): "`compareSpending` still equals two `summarizeTransactions` calls, `saved` included, in both card modes."** The `#41` block in `tests/mcp/tools/compare-spending.test.ts`: append to `rows` an `invest-in` (−700.00, `03000000`, acc-1, November) and a pot withdrawal (+50.00, pot code, October); in the existing per-mode `it`, add `assert.deepEqual(compared.periodA["saved"], summaryA["saved"])` and the same for B. The existing "leaves the bill payment out" figures (`"30.00"`, `"150.00"`) must not move.

Supporting tests (required, not ATs): `tests/pluggy/mapper.test.ts`, `tests/pluggy/wire.test.ts`, `tests/storage/migrations.test.ts`, `tests/storage/transactions.test.ts` (commit 1 list); `tests/core/compare-spending.test.ts` (`PeriodSpending.saved`; a saved-only group never appears in `changes`); `tests/mcp/tools/transactions.test.ts` and `compare-spending.test.ts` (descriptions mention `saved`, "not spending", "omitted", and never the old tool name). Existing exact-shape assertions are updated, never deleted.

---

## Implementation order (TDD)

**Step 0 (before any code):** rebase on `origin/main`. Baseline: `npm test` all green. Check that no merged sibling took CACHE `to: 6`; if one did, use the next number and say so in the PR body.

**Task 0 (live verification of the signal, before commit 2):** re-run the throwaway probe (outside the repo, prints counts only). Expected: every pot-looking row carries `TRANSFERENCIA_SALDO_RESERVADO`, no other row does, no non-string values. **Stop condition:** if a pot-looking row lacks the code or another row carries it, stop and report the counts; don't add a text fallback.

**Commit 1:** commit-1 tests red → wire, `Transaction`, mapper, storage column, migration `to: 6`, fakes/literals → plan copy → CI sequence → `feat: keep Pluggy's operation code for each transaction in the cache`.

**Commit 2:**
1. AT4's "nothing changes without saved rows" assertions written first, green on the unchanged code.
2. AT1, AT2, AT3, the rest of AT4, AT5 → red.
3. `money-kept.ts`, `isManualCategory`, `Classification` export + `RULES` → core tests green.
4. Accumulator consolidation (`addMoney`), `GroupState`/`GroupMoney`/`Aggregate`/`GroupedRows`/`PeriodSpending` fields, `toOthersGroup`.
5. `savedField`, `formatResponse`/`formatGroup`/`serializePeriod`, descriptions → AT1/AT5 green.
6. Mutation, scoped (below); kill survivors with an assertion or disable with a one-line reason (`// Stryker disable next-line <Mutator>: <why>`, e.g. the `zero` outcome as today).
7. CI sequence → `fix: count money set aside as saved instead of spending or income`.

**Commit 3:** ADR-0013, ADR-0014, ADR index rows, README; `humanizer` over every prose change and the two description sentences → CI sequence → `docs: record the saved rule and the open question on interest and dividends` (body: `Closes #50`).

**Live AC check (after commit 2, before the Finish Line; nothing committed):** a throwaway script outside the repo spawns `node src/bin/cata-centavo.ts` (no argument = stdio server) through the MCP SDK's `StdioClientTransport`, with a fresh `XDG_CACHE_HOME` (fresh cache, so it rebuilds from Pluggy) and an `XDG_DATA_HOME` (a copy of the real `data.db`, so corrections apply and the real one is never written). It calls `summarizeTransactions` for 2026-11-01…2026-11-30 (`groupBy: "category"`) and `compareSpending` October vs November, and prints **booleans and counts only**: `saved` present; Nov `saved.deposited` and `saved.withdrawn` > 0; the `03000000` group's `spent` is `"0.00"`; the `03000000` group's `received` equals the sum of its `03060000` rows from `listTransactions` (dividends still income); `compareSpending.periodB.saved` deep-equals summarize's; and, over 2025-12-01…2026-11-30, whether the `05000000` and `04000000` category groups carry `saved` (the pot deposits and the pot withdrawal Pluggy files as an own transfer). Delete the temp dir afterwards. If the live check disagrees with the ATs, stop and report.

Mutation scope (after commit 2, not a CI gate): `node tools/stryker-preflight.js && npx stryker run --force --mutate "src/core/money-kept.ts,src/core/category-source.ts,src/core/aggregate.ts,src/core/group-cap.ts,src/core/compare-spending.ts,src/mcp/tools/transactions-format.ts,src/mcp/tools/compare-spending-format.ts,src/pluggy/wire.ts,src/pluggy/transaction-mapper.ts,src/storage/transaction-row.ts,src/storage/transactions.ts,src/storage/migrations.ts" && npm run mutation:report`.

## Rebase notes (exact)

- **#39** (`fix/39-loan-kind-lookup`, `loan-mapper.ts`): no overlap with `wire.ts`/`transaction-mapper.ts` hunks; if it lands first, rebase is clean or a trivial import-line conflict.
- **#48** (`feat/48-match-and-preview`) merges **after** #50. It edits the same description strings and appends to `tests/mcp/server.test.ts` / `docs/adr/README.md` (0015/0016). This branch adds sentences only, after the exclusion sentence, and leaves `server.test.ts` alone, so #48's rebase is local. If #48 somehow lands first: keep its text and insert ours after the exclusion sentence; keep its ADR rows and put 0013/0014 in numeric order.
- **#43** starts from `main` after this merges: it appends one `RULES` entry (flag stamped by a pre-pass in `spending-period.ts`), reuses `isManualCategory`, and extends AT5's block. Nothing in this PR should anticipate its flag.

## Risks (specific)

- **The CACHE bump drops every user's cache once.** That is the rebuild policy working as designed; the first call after upgrading re-walks Pluggy (slower, rate-limited). Say so in the PR body.
- **Order of `RULES` is behaviour.** Moving the pot rule after `isSelfTransfer` silently drops the `04000000` pot withdrawal from `saved` (AT1 and AT3 catch it). A comment on the array says so.
- **`toOthersGroup`'s `sum`** is typed on field names; forgetting the two new fields makes "Outros" lose saved money while the top level keeps it (AT1's merchant-axis sum catches it).
- **Shape validation of `operationType` can fail a sync** if Pluggy ever sends a non-string. The live probe saw none across the full history; it is the same contract every other field we read has.
- **Investimentos trusts the resolved category.** A row Pluggy misfiles under `03` leaves `spent` silently; the fix is a correction (AT2). Recorded in ADR-0013.
- **Line budgets** stay far from 250 (see Design); `storage/transactions.ts` 236 → 238.

## Not in scope

A description-text fallback for pots (rejected); showing `operationType` in `listTransactions`/`getTransactionDetails`; `saved` in `compareSpending` groups (Q4); moving interest/dividends (ADR-0014 is `proposed`); `listInvestmentTransactions`, `listRecurringPayments`, `getBillSummary`, `bill-rows` (unchanged); card bill payments (#43); the README tool list; `CHANGELOG.md` (written at release); anything under `.github/workflows/`.

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket move. Run every step in order without asking.

Base branch: `origin/main` · Branch: `fix/50-money-set-aside` · Ticket: GitHub issue `#50` (MarcusXavierr/cata-centavo; no project-board step)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created or modified. Nothing else.

Working directory: the branch's checkout. User rule: tests **and** linter before **every** commit (all three commits, and any fix commit), in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

### Basic Package
1. **Tests:** first the related files: `node --test tests/core/money-kept.test.ts tests/core/aggregate.test.ts tests/core/compare-spending.test.ts tests/core/category-source.test.ts tests/core/self-transfer.test.ts tests/core/subcategory-coverage.test.ts tests/pluggy/wire.test.ts tests/pluggy/mapper.test.ts tests/storage/migrations.test.ts tests/storage/transactions.test.ts tests/storage/money-kept.test.ts tests/storage/savings-pot-wire.test.ts tests/mcp/saved.test.ts tests/mcp/tools/transactions.test.ts tests/mcp/tools/compare-spending.test.ts tests/mcp/server.test.ts`. Then the full suite as CI runs it: `npm test`, checking that it reports a non-zero test count and `fail 0`. All pass, count above the 1572 baseline (or the post-rebase baseline).
2. **Lint / format:** `npm run lint` (CI's `eslint src tests`; the user rule wants the full CI step). While iterating: `npx eslint <changed .ts files> --format ./tools/eslint-formatter-agent.js`. Errors fail (`local/complexity-ceiling` included). Warnings in changed files are sensors: split any file near `max-lines` 250, keep functions under 50 lines / complexity 6, no ternaries. CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps` (`src/core/` imports nothing from storage/mcp/pluggy; `money-kept.ts` is not an orphan). Fix every error in code, never with ignores or baselines.
   - Mutation (Implementation order, after commit 2), scoped to new/changed src files only. Not a CI gate.
   - N/A: `npm run build` and the `floor` job (build steps); `npm run coverage` (a report).

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm the problem is real, comes from this branch, and that the fix respects the project's rules (CLAUDE.md, ADR-0002, ADR-0006, ADR-0011, ADR-0013, the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread. Reject any finding that undoes a Marcus decision (50-Q1…Q4: e.g. "add a description fallback", "always show `saved`", "put `saved` in compare groups") and cite the decision.

Before staging any committed doc (`docs/plans/2026-12-16-money-set-aside-plan.md`, ADR-0013/0014, README): check for local paths and harness notes and rewrite any hit generically; no amount from the user's statements; the old tool name must not appear in the diff (only the `Bank` interface method of that name may). Added lines containing `***` (masked text) are a stop: `git diff --staged | grep -n '^+.*\*\*\*'` must be empty except intentional Markdown.

4. **Implementation review:** stage the changed files by name (never `git add -A` / `.`). Run `flagrare:implementation-review`, covering each reviewer role. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit the feature:** three commits (Conventional Commits, as in `git log`), each preceded by a green Basic Package; if the work arrived in one pass, split it by staging files by name, and make sure each commit's tree passes the CI sequence on its own (`git stash -k` the rest and run it):
   - **Commit 1:** `feat: keep Pluggy's operation code for each transaction in the cache`. Files: `src/pluggy/wire.ts`, `src/pluggy/transaction-mapper.ts`, `src/core/transaction.ts`, `src/storage/migrations.ts`, `src/storage/transactions.ts`, `src/storage/transaction-row.ts`, `tests/fakes/transaction-builder.ts`, `tests/pluggy/wire.test.ts`, `tests/pluggy/mapper.test.ts`, `tests/storage/migrations.test.ts`, `tests/storage/transactions.test.ts`, every test file/fixture `tsc` made gain `operationType: null`, `docs/plans/2026-12-16-money-set-aside-plan.md`.
   - **Commit 2:** `fix: count money set aside as saved instead of spending or income` (body: the rule and its order; the CACHE bump drops the cache once). Files: `src/core/money-kept.ts` (new), `src/core/category-source.ts`, `src/core/aggregate.ts`, `src/core/group-cap.ts`, `src/core/compare-spending.ts`, `src/mcp/tools/transactions-format.ts`, `src/mcp/tools/compare-spending-format.ts`, `src/mcp/tools/transactions.ts`, `src/mcp/tools/compare-spending.ts` (description sentences), `tests/core/money-kept.test.ts` (new), `tests/core/aggregate.test.ts`, `tests/core/compare-spending.test.ts`, `tests/core/category-source.test.ts`, `tests/storage/money-kept.test.ts` (new), `tests/storage/savings-pot-wire.test.ts` (new), `tests/mcp/saved.test.ts` (new), `tests/mcp/tools/transactions.test.ts`, `tests/mcp/tools/compare-spending.test.ts`.
   - **Commit 3:** `docs: record the saved rule and the open question on interest and dividends` (body: `Closes #50`). Files: `docs/adr/0013-count-money-set-aside-as-saved.md`, `docs/adr/0014-interest-and-dividends-stay-income.md`, `docs/adr/README.md`, `README.md`.
   - Never stage `CHANGELOG.md`, `.github/workflows/`, the probe or live-check scripts, or anything outside these lists without a reason in the report.
5. **Bug review:** load `skill_view(name="plan-finish-line", file_path="reviewer-brief.md")` and run its brief against `git diff origin/main...HEAD`, split into file groups per the brief's size table (core / pluggy+storage / mcp / tests / docs), without consulting this plan or the issue.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** `git push -u fork HEAD` (remote `fork` = `https://github.com/marcusxavier-scrumlaunch/cata-centavo.git`). Then `flagrare:open-pr` as a cross-repo PR shaped like the recent ones (`gh pr view 44 --repo MarcusXavierr/cata-centavo --json body`): body in a file outside the repo (Summary / Code / Testing, humanized, no sandbox paths, no personal amounts), containing `Closes #50` and mentioning: the `saved` shape and when it appears; the rule and its order (pot before own-transfer unless corrected by hand; Investimentos except `03060000`); pots recognised by `operationType`, verified on live data by counts only (18 of 18, no false positives); the new `operation_type` column and CACHE `to: 6` (cache rebuilt once on upgrade); compare carries `saved` per period only; ADR-0013 (accepted) and ADR-0014 (proposed, open question for Marcus); `isManualCategory` and the exported `Classification` for #43. Then `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:fix/50-money-set-aside --title "fix: count money set aside as saved, not as spending or income" --body-file <body file>`. If the push is refused, stop after the local commits and report the exact commands.
9. **Ticket:** no board step. Confirm the PR body contains `Closes #50` and record it in the report.
10. **Post-PR verification:** with `N` = the new PR number, `gh pr view N --repo MarcusXavierr/cata-centavo --json closingIssuesReferences,mergeable,statusCheckRollup`. Expect `closingIssuesReferences` to include issue 50 (if empty, fix the body with `gh pr edit N --repo MarcusXavierr/cata-centavo --body-file <body file>` and re-check) and `mergeable` to be `MERGEABLE`. `CONFLICTING` means a sibling landed: rebase per "Rebase notes", re-run the Basic Package, `git push --force-with-lease fork HEAD`, re-check. Wait for checks (`gh pr checks N --repo MarcusXavierr/cata-centavo --watch`). A red check from this branch gets fixed (Basic Package → `fix:` commit → push). A check also red on `origin/main` is reported, not fixed.

Final report: PR URL, `Closes #50` present, `closingIssuesReferences`/`mergeable`/checks state from step 10, CACHE `to` used, signal verification and live AC check outcomes (booleans/counts only), each review finding applied or rejected with its reason, every `N/A` and fallback.
