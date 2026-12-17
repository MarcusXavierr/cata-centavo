# Transaction details show the card, the merchant and a differing raw description. Implementation plan (#23)

**Goal:** `getTransactionDetails` returns the identity Pluggy sends on a transaction: the card's last four digits (`card: { lastFour }`), the merchant (`merchant: { businessName, cnpj, cnae }`), and the bank's raw description (`descriptionRaw`), the last one only when it differs from `description`. Each key is omitted, never blank, when Pluggy sent nothing. The path is `wire.ts` → `Transaction` → `toTransaction` → five new `cache.db` columns (CACHE `{to: 7}`, whose rebuild policy re-harvests every row, so a cache built before the change serves the new fields after one load) → codec → `formatDetail`. `listTransactions` and every aggregate are unchanged. The coverage measured on 2026-12-16 goes into a research note, and ADR-0021 supersedes ADR-0001 §12.1's field table without editing ADR-0001.

**Inputs:** issue #23 (= `docs/backlog/04-surface-merchant-identity.md`, plus its "Update (2026-12-13)" section), the intake brief (its "Investigation results" table is the source of every number in the research note), Marcus's final decisions 23-Q1…Q5 (table below). Branch `feat/23-merchant-identity`, based on `origin/main` @ `0d8cc5c` (PR #56 / issue #43 merged: `src/core/bill-payment.ts`, ADR-0018, test fixture changes; none of them touch the files this plan changes). Step 0 records the test baseline.

**Runtime:** Node 26 (`node --version` → `v26.x`). A test run that prints `tests 0` executed nothing and is a failure. **No live Pluggy call in this plan**: the coverage numbers were measured during intake by throwaway scripts that stay outside the repo. Every test uses synthetic data: synthetic last fours (`"0042"`, `"7781"`), a synthetic CNPJ, made-up business names.

**Naming:** the totals tool is `summarizeTransactions` (renamed in 0.4.0). The old name (`get` + `Transactions` as one word) must not appear anywhere this branch touches: code, descriptions, docs, tests, ADRs, commit messages, PR body.

---

## Decisions in force (Marcus, final)

| # | Decision |
|---|---|
| 23-Q0 | **One PR, three commits**, each passing the full CI sequence on its own: (1) wire + domain + mapper + CACHE `{to: 7}` + codec + columns, with the pluggy/storage tests; (2) `formatDetail` + tool description + tool tests and the e2e; (3) research note + ADR-0021 + both indexes + README. **CACHE `{to: 7}`** (the rebuild policy re-harvests, which satisfies AC2). **No DATA migration.** |
| 23-Q1 = A | Store `descriptionRaw`. Show it in `getTransactionDetails` **only when it differs from `description`**: a comparison of the two structured fields, no text heuristic. Today it never differs (0 of 3,253 rows that carry it), so today it never shows. |
| 23-Q2 = A | **Full path for `merchant { businessName, cnpj, cnae }`**: wire schema, domain, mapper, cache columns, details output when present. Tested with synthetic data only (0% live coverage today). |
| 23-Q3 = A | Card last four (`creditCardMetadata.cardNumber`) **only in `getTransactionDetails`**, as `card: { lastFour }`. **Not** in `listTransactions`. Grouping or filtering by card is out of scope (the parent opens a follow-up issue). |
| 23-Q4 = A | **Do not edit ADR-0001.** Add `docs/research/2026-12-16-transaction-identity-coverage.md` (measured coverage per account type, counts and % only), ADR-0021 refining 0001 §12.1 and superseding its field table, and "§12.1's field table superseded by ADR-0021" on **the 0001 row of `docs/adr/README.md` only** (precedent: the ADR-0004 note on the same row). |
| 23-Q5 = A | **Do not store** the counterparty's bank, branch or account number. |
| Absence | Every new field is omitted (not `""`, not `null` on the wire) when Pluggy sends nothing: `textResult`'s `prune()` drops `null` keys, so the formatter returns `null`/`undefined` and the ATs assert the key is absent. |
| ADR number | **0021 only.** 0018 is #43's (merged), 0019/0020 belong to #45. Never another number. |
| Merge order | #43 (merged), then #23, then #45. #45 adds DATA `{to: 4}` and no CACHE migration, so `{to: 7}` is uncontested. |

## What exploration established (grounding)

- **Wire.** `src/pluggy/wire.ts:174` `CREDIT_CARD_METADATA` already has `cardNumber: z.string().optional()` (nested fields are omitted, never null: recon note 2026-07-26 §"Absence is signalled two different ways"). `TRANSACTION` (`:194`) already has `descriptionRaw: z.string().nullish()`. There is **no `merchant`** in `TRANSACTION`, so Zod strips it today. Top-level transaction keys arrive explicitly `null` (`merchant: null` on 1358 of 1751 rows in July).
- **Mapper.** `src/pluggy/transaction-mapper.ts` (172 lines): `toTransaction` (`:150`) spreads `originalDetails`, `paymentDetails` and `cardDetails`. `cardDetails` returns an all-null object when `creditCardMetadata` is absent, else `cardMetadataDetails` (`:108`), which never reads `cardNumber`. `descriptionRaw` is never read. Helpers: `toDigits` (strips non-digits, `""` → `null`), `stringOrNull`, `numberOrNull`.
- **Domain.** `src/core/transaction.ts` `Transaction` (65 lines), one docblock per field; `operationType` is last. Nothing in `src/core/` reads the new fields, so classify/summarize/compare/match/bill pairing are untouched.
- **Storage.** `src/storage/migrations.ts` `CACHE_MIGRATIONS` ends at `{to: 6}` (`ALTER TABLE transactions ADD COLUMN operation_type TEXT;`). Its docblock: "**Bump `to` when the mapper starts reading a new field**". `openDatabases` opens `cache.db` with `policy: "rebuild"` (`src/storage/db.ts`): a version mismatch drops and replays every migration from 0, which empties `transactions` and `transaction_sync`, so the next `reader.load` walks Pluggy again. `src/storage/transactions.ts` (233 lines): `TRANSACTION_COLUMNS` + the `ON CONFLICT(id) DO UPDATE SET` list. `src/storage/transaction-row.ts` (85 lines): `rowToTransaction` and `transactionValues`, whose positional order must match `TRANSACTION_COLUMNS`.
- **Output.** `src/mcp/tools/transaction-details.ts` (179 lines): `formatDetail` (`:105`) picks fields explicitly; `formatCounterparty`/`formatInstalment` return a nested object or `undefined`. `GET_TRANSACTION_DETAILS_DESCRIPTION` (`:20`). `listTransactions`' `formatListRow` (`list-transactions.ts:154`) also picks fields explicitly, so the new fields cannot leak into it. No tool serializes a whole `DerivedTransaction`, and the only log line in storage that names a row (`harvest.ts:108`) logs `transactionId` and `categoryId`.
- **`prune()`** (`src/mcp/format.ts:27`) drops `null`/`undefined` recursively but **keeps `{}`**, so a nested block must return `undefined` when every member is null.
- **Exact template: commit `11764f6`** (#50, `operationType`): wire + domain + mapper + `{to: 6}` + codec + `TRANSACTION_COLUMNS` + builder + fixture, plus tests in `wire.test.ts`, `mapper.test.ts`, `migrations.test.ts`, `transactions.test.ts`, `diagnostics.test.ts`.
- **Wire-to-store test pattern:** `tests/storage/savings-pot-wire.test.ts`: real `createPluggyClient` over `fakeFetch` serving raw Pluggy JSON, real `openDatabases` on files under `tmpdir()`, real `createTransactionReader`; `stampPreviousCache` writes a cache at the previous version with a row and a sync stamp, then asserts the reopen rebuilds and `walks.length === 1`.
- **MCP e2e pattern:** `tests/mcp/bill-payments.test.ts` / `subcategories.test.ts`: `createServer({ source, version, log })` + `InMemoryTransport.createLinkedPair()` + SDK `Client`. `Source` (`src/mcp/source.ts`) is `{ ok: true, connections, bank, toFailure, reader, writer }`, so a test can assemble one from the real Pluggy client and the real reader over real files.
- **Version pins that move to 7:** `tests/storage/migrations.test.ts:67` (`[5, 6]` → `[6, 7]`), `:125` and `:147` (`user_version` 6 → 7), `tests/storage/diagnostics.test.ts:48` (`cacheVersion` 6 → 7), `tests/storage/savings-pot-wire.test.ts:126` (`user_version` 6 → 7; its `stampPreviousCache` stays at `to <= 5`, still a previous version).
- **Builder:** `tests/fakes/transaction-builder.ts` `tx()` is the only `Transaction` literal in `src/` + `tests/`; `tsc` forces every new field there.
- **Fixture:** `tests/fixtures/transactions-page.json` already carries `"descriptionRaw": "PAG*DEIVYN LANCHES LTDA 03/12"` on one row and `null` on four; no `cardNumber`, no `merchant`.
- **Line budgets** (max-lines warns at 500, ADR-0017): `wire.ts` 265 → ~275, `transaction-mapper.ts` 172 → ~205, `transaction.ts` 65 → ~85, `transactions.ts` 233 → ~245, `transaction-row.ts` 85 → ~95, `transaction-details.ts` 179 → ~205. No split.
- **Complexity ceiling** is a lint error (`local/complexity-ceiling`; `complexity` warns at 6). Each new helper below stays at 4 or less.

---

## Design

### Commit 1: Pluggy's identity fields reach the cache

- **`src/pluggy/wire.ts`:** a new schema next to `PAYMENT_DATA`, and one key in `TRANSACTION`:
  ```ts
  /**
   * Pluggy's enrichment block naming the business behind a charge. Measured on
   * 0 of 3,323 rows on 2026-12-16 and on 22.4% in July 2026 (ADR-0021).
   */
  export const MERCHANT = z.object({
    businessName: z.string().nullish(),
    cnpj: z.string().nullish(),
    cnae: z.string().nullish(),
  });
  // in TRANSACTION, after descriptionRaw:
  merchant: MERCHANT.nullish(),
  ```
  Zod strips the keys we do not read (`name`, `category`). Members are `.nullish()` rather than `.optional()` because nobody has measured how absence looks inside `merchant` today, and a schema that is too strict rejects the whole page (`ResponseShapeError`), which would take every tool down for a field we only display. `cardNumber` and `descriptionRaw` need no wire change.
- **`src/core/transaction.ts`:** five fields after `operationType`, each with a docblock:
  - `descriptionRaw: string | null`: "The institution's raw text, verbatim. Shown only when it differs from `description`; identical on every row measured in 2026-12."
  - `cardLastFour: string | null`: "The last four digits of the card that made a card purchase. Personal data: returned to its owner, never logged."
  - `merchantBusinessName: string | null`, `merchantCnpj: string | null` ("digits only, like `document`"), `merchantCnae: string | null` ("verbatim"). One docblock over the three: "From Pluggy's enrichment block, absent on every row measured in 2026-12 (ADR-0021)."
- **`src/pluggy/transaction-mapper.ts`:**
  - `CardDetails` gains `"cardLastFour"`. `cardDetails`' all-null branch adds `cardLastFour: null`; `cardMetadataDetails` adds `cardLastFour: lastFourDigits(metadata.cardNumber)`.
  - `lastFourDigits(value: string | undefined): string | null` = `toDigits(value)?.slice(-4) ?? null`. Only the last four are ever stored, even if Pluggy one day sends more (measured: always exactly four digits, unmasked, on 2,134 of 2,149 card rows).
  - New `IdentityDetails = Pick<Transaction, "descriptionRaw" | "merchantBusinessName" | "merchantCnpj" | "merchantCnae">` and `identityDetails(wire)`, spread in `toTransaction` like the other three. `descriptionRaw: textOrNull(wire.descriptionRaw)`; when `wire.merchant` is null/undefined, the three merchant fields are `null`; otherwise `merchantBusinessName: textOrNull(businessName)`, `merchantCnpj: toDigits(cnpj)`, `merchantCnae: textOrNull(cnae)`.
  - `textOrNull(value: string | null | undefined): string | null`: `null` for `null`, `undefined` or a string that is empty after `trim()`; otherwise the value **verbatim** (not trimmed). This is what makes "omitted rather than blank" hold for a `""` Pluggy might send.
  - No change to `description`/`descriptionNorm`.
- **`src/storage/migrations.ts`:** append
  ```ts
  {
    to: 7,
    up: `
      ALTER TABLE transactions ADD COLUMN description_raw TEXT;
      ALTER TABLE transactions ADD COLUMN card_last_four TEXT;
      ALTER TABLE transactions ADD COLUMN merchant_business_name TEXT;
      ALTER TABLE transactions ADD COLUMN merchant_cnpj TEXT;
      ALTER TABLE transactions ADD COLUMN merchant_cnae TEXT;
    `,
  },
  ```
- **`src/storage/transactions.ts`:** the five column names appended to `TRANSACTION_COLUMNS` (after `"operation_type"`) and five `x = excluded.x` lines appended to the `ON CONFLICT` list.
- **`src/storage/transaction-row.ts`:** `rowToTransaction` reads the five with `nullableString`; `transactionValues` appends `row.descriptionRaw, row.cardLastFour, row.merchantBusinessName, row.merchantCnpj, row.merchantCnae` in the same order as the columns.
- **`tests/fakes/transaction-builder.ts`:** five `null` defaults.
- **`tests/fixtures/transactions-page.json`:** one card row gains `"cardNumber": "0042"` in `creditCardMetadata`; one row gains a synthetic `"merchant": { "name": "EXEMPLO", "businessName": "EXEMPLO COMERCIO LTDA", "cnpj": "12.345.678/0001-95", "cnae": "4711302", "category": "Supermercados" }`; the others gain `"merchant": null` (the July shape: top-level keys always present). Synthetic values only.
- **`docs/plans/2026-12-17-merchant-identity-plan.md`:** the sanitized copy of this plan.

### Commit 2: details show them

- **`src/mcp/tools/transaction-details.ts`** `formatDetail` gains three keys, placed after `description`/`descriptionNorm` (`descriptionRaw`) and after `billId` (`card`, `merchant`):
  - `descriptionRaw: rawDescription(row)`: `null` when `row.descriptionRaw` is `null` or `=== row.description`, else the raw text. Exact string comparison of the two stored fields (23-Q1).
  - `card: formatCard(row)`: `undefined` when `row.cardLastFour === null`, else `{ lastFour: row.cardLastFour }`.
  - `merchant: formatMerchant(row)`: `undefined` when all three merchant fields are `null`; otherwise `{ businessName, cnpj, cnae }` with the raw nullable values, and `prune()` drops the null members. That keeps the helper at complexity 4 instead of copying `formatCounterparty`'s if-per-key shape, which would cross 6 with three keys.
- **`GET_TRANSACTION_DETAILS_DESCRIPTION`:** one "Use this tool when" bullet, "You need to know which card made a purchase or which business is behind a charge.", and in Returns: "A card purchase carries `card.lastFour`, the last four digits of the card used. `merchant` (`businessName`, `cnpj`, `cnae`) appears when Pluggy identifies the business, and `descriptionRaw` only when the bank's raw text differs from `description`. Each key is omitted when there is nothing to show." Keep the three-part template.
- `listTransactions`, `summarizeTransactions`, `compareSpending`, `previewSpendingGroup`, `match`/`search`: no change.

### Commit 3: the record

- **`docs/research/2026-12-16-transaction-identity-coverage.md`** (new). Counts and percentages only, never a value. Sections: *Method* (one throwaway script against the live API over every connection's full history, 5 connections, 11 accounts, 3,323 rows from 2025-07 to 2027-01 including future instalments, printing only counts; the script is not committed); *Coverage by account type*, the brief's table (BANK 1,174 / CREDIT 2,149: `merchant` 0 / 0; `descriptionRaw` present 1,108 (94.4%) / 2,145 (99.8%); `descriptionRaw ≠ description` 0 / 0; `cardNumber` — / 2,134 (99.3%), always four digits; `paymentData` 1,108 / 11; counterparty document 546 (46.5%, 186 CNPJs) / —; counterparty name 211 (18.0%) / —; counterparty account, branch, ISPB 495 / 495 / 516 / —); *What changed since July* (22.4% merchant then, 0 now; `descriptionRaw` was 96.7% and nobody compared it to `description`); *Cards per card account* (distinct last fours per account: 2, 11, 2, 3, with the row split shape described in words, and "in every card account exactly one last four matches the account's number"; no last four printed); *Fields seen and not read* (`creditCardMetadata.paymentType`, `transactionDateTime`, `billPostDate`, `otherCreditsType`, `feeTypeAdditionalInfo`, `operationTypeAdditionalInfo`, counts only); *Where it landed* (this issue, ADR-0021). Plus one row in `docs/research/README.md` (Date `2026-12-16`, Triggered by "Issue #23 (merchant identity)", Informed "`getTransactionDetails` card and merchant fields, ADR-0021").
- **`docs/adr/0021-carry-transaction-identity-on-measured-coverage.md`** (new, MADR, front matter `status: accepted`, `date: 2026-12-17`, `decision-makers: Marcus Xavier`, like ADR-0018). Title: "Carry the card's last four, the merchant and the raw description to transaction details on measured coverage (refines 0001 §12.1 and supersedes its field table)". One decision: which identity fields Pluggy sends we store and show, and where.
  - Context: §12.1's table said `merchant.cnpj` "comes back undefined"; its 2026-07-26 amendment measured 22.4%; on 2026-12-16 it is 0 of 3,323. ADR-0001 is accepted and stays as written; this record replaces the table.
  - The replacement table (field → measured coverage per account type on 2026-12-16 → what the server does with it), covering every row of §12.1's table plus `cardNumber`.
  - Considered options: store and show all three, raw only when it differs, card in details only (chosen); card only, drop merchant and raw (the backlog's 2026-12-13 update); accept `merchant` on the wire without storing it; show `descriptionRaw` always; card last four in `listTransactions` too; also store the counterparty's bank, branch and account.
  - Consequences, both sides. Good: the card answers "which card was this" on 99.3% of card rows; merchant and a cleaner raw text show up with no code change if Pluggy resumes enrichment, after the next sync. Bad: three columns that are empty today; `descriptionRaw` never shows today, so an agent sees nothing new from it; the card's last four now sits in `cache.db` (personal data, local, never logged); upgrading rebuilds `cache.db`, so the first call after the upgrade re-walks every connection's full history; the table is one wallet in December 2026 and will drift again. Neutral: the counterparty's bank details stay dropped (third-party personal data, and the CNPJ already identifies a business better).
  - Confirmation: the e2e test of this issue; a new measurement replaces the table with a new record.
- **`docs/adr/README.md`:** append the 0021 row after 0018 (0019/0020 land later with #45; numbers are never reused, a gap is fine). On the 0001 row only, the status becomes `accepted (§14.1's loans-as-accounts part superseded by ADR-0004; §12.1's field table superseded by ADR-0021)`. **`docs/adr/0001-stack-and-architecture.md` is not touched.**
- **`README.md`:** the `getTransactionDetails` bullet (line ~161): "full details for a bounded set of transaction ids, including the last four digits of the card a purchase was made with, and the merchant's registered name, CNPJ and CNAE when Pluggy sends them." Under **What it cannot see**, one bullet: Pluggy sent no merchant identity on any transaction measured in December 2026, so `merchant` only appears if that changes, and the bank's raw description matched the description on every row, so it rarely appears. Run the `humanizer` skill over every prose change (README, docblocks, ADR, note, tool description).

### Design patterns

- **Anti-Corruption Layer (the mapper), extended.** Pluggy's nested `creditCardMetadata.cardNumber` and `merchant.*` become flat domain fields in our vocabulary (`cardLastFour`, `merchantCnpj`) in `toTransaction`, and the wire shape never crosses into `core/` or `mcp/`. The rule "only four digits are ever kept" lives at that boundary.
- **Presentation Model in `formatDetail`.** The stored row keeps every field verbatim; the decision to hide an identical raw description or an empty merchant block is presentation, made once in the formatter, so the rule can change later without a migration.
- No other patterns needed: the rest is the column plumbing commit `11764f6` already established.

---

## Acceptance tests (write first, red → green)

Behavior-first against public surfaces: the MCP tool call and its JSON, the store/reader's `byIds`, `toTransaction`, `TRANSACTION_PAGE.parse`. Fakes only at the Pluggy HTTP boundary (`fakeFetch`) and the clock. Absent keys are asserted as absent (`!("card" in detail)`), never `null`. Synthetic data only.

**AT1 (e2e, assembled server over real files): "Asked about a card purchase, getTransactionDetails shows the card's last four, the merchant and the differing raw description, omits each one Pluggy did not send, and a cache built by the previous version serves them after one load."** New file `tests/mcp/transaction-identity.test.ts` (commit 2). Assemble a `Source` by hand: `createPluggyClient` over `fakeFetch` serving raw Pluggy JSON (router copied from `savings-pot-wire.test.ts`: `/items/:id`, `/accounts` with one BANK and one CREDIT account, `/v2/transactions`, `/identity`), real `openDatabases` on files under `tmpdir()`, real `createTransactionReader`, a dummy writer; then `createServer` + `InMemoryTransport` + `Client`. Rows:
- `card-buy` (CREDIT): `cardNumber: "0042"`, `merchant: { businessName: "EXEMPLO COMERCIO LTDA", cnpj: "12.345.678/0001-95", cnae: "4711302", name: "EXEMPLO" }`, `description: "VINDI *EXEMPLO"`, `descriptionRaw: "VINDI*EXEMPLO COM 01/03"` → `card: { lastFour: "0042" }`, `merchant: { businessName: "EXEMPLO COMERCIO LTDA", cnpj: "12345678000195", cnae: "4711302" }` (no `name`), `descriptionRaw: "VINDI*EXEMPLO COM 01/03"`.
- `card-plain` (CREDIT): `cardNumber: "7781"`, `merchant: null`, `descriptionRaw` equal to `description` → `card: { lastFour: "7781" }`; no `merchant` key, no `descriptionRaw` key.
- `pix` (BANK): no `creditCardMetadata`, `merchant: null`, `descriptionRaw: null` → no `card`, `merchant` or `descriptionRaw` key.
- Previous-version cache: before the server opens, stamp `cache.db` at `to <= 6` with `card-buy` already cached (old columns only) and a `transaction_sync` stamp (the `stampPreviousCache` pattern). After the first `getTransactionDetails` call, `user_version` is 7, the fake recorded exactly one `/v2/transactions` walk, and `card-buy` shows the three fields above. No file was deleted by the test.
- `listTransactions` over the same range: no row carries `card`, `merchant` or `descriptionRaw` (23-Q3).

**AT2 (integration, wire to store on real SQLite): "A page from Pluggy is stored with the card's last four, the raw description and the merchant, and a cache stamped at version 6 is rebuilt and walked again so the cached card row picks them up."** New file `tests/storage/transaction-identity-wire.test.ts` (commit 1), same harness as `savings-pot-wire.test.ts` minus the MCP layer, asserting through `reader.byIds`: `card-buy` has `cardLastFour "0042"`, `descriptionRaw` verbatim, `merchantBusinessName`, `merchantCnpj "12345678000195"`, `merchantCnae "4711302"`; `pix` has all five `null`. Second `it`: previous cache at 6 → `user_version` 7 on open, `walks.length === 1` after `load`, fields present. Third `it`: a page whose `merchant.cnpj` is a number is refused with a `ResponseShapeError` naming `merchant` (the `operationType` precedent).

**AT3 (pure mapper table): "Mapping keeps only the last four digits of the card, digits only for the merchant's CNPJ, and turns blanks into absence."** `tests/pluggy/mapper.test.ts`, one table test over `toTransaction` (commit 1):
- `cardNumber "0042"` → `"0042"`; `"5502 09** **** 1234"` → `"1234"`; `"123456789012"` → `"9012"`; `""` → `null`; absent `cardNumber` → `null`; no `creditCardMetadata` → `null`.
- `merchant` `null` / absent → all three `null`; `{ businessName: "", cnpj: "", cnae: "  " }` → all `null`; `{ cnpj: "12.345.678/0001-95" }` → `merchantCnpj "12345678000195"`, others `null`; `businessName " Exemplo Ltda "` kept verbatim.
- `descriptionRaw` `null` → `null`; `""` → `null`; `"PAG*EXEMPLO 03/12"` → verbatim, even when equal to `description` (the store keeps it; only the formatter hides it).
- The existing "extracts the detail fields" table, fed from the fixture, gains the five fields in its expectations.

**AT4 (tool integration through the handler): "Details omit each identity block when it is empty, show only the merchant members Pluggy sent, and show the raw description only when it differs."** `tests/mcp/tools/transaction-details.test.ts` (commit 2), `handleGetTransactionDetails` over `derived()` rows, one table test:
- `cardLastFour "0042"` → `card` deep-equals `{ lastFour: "0042" }`; `null` → no `card` key.
- merchant all `null` → no `merchant` key; only `merchantCnae "4711302"` → `merchant` deep-equals `{ cnae: "4711302" }`; all three → all three keys.
- `descriptionRaw` `null` → absent; equal to `description` → absent; different → present, verbatim.
- `GET_TRANSACTION_DETAILS_DESCRIPTION` mentions `card`, `lastFour`, `merchant`, `descriptionRaw` and "omitted", and never the old totals-tool name.

Supporting tests (required, not ATs), commit 1, following `11764f6`:
- `tests/pluggy/wire.test.ts`: a page with `merchant` null, absent, and populated (with extra `name`/`category`) parses; the parsed transaction carries no `name`/`category` under `merchant`.
- `tests/storage/transactions.test.ts`: "round-trips every field" gains the five fields; one `it` "re-reads the identity fields after an upsert of the same id, by id and by query" (the `operationType` pair).
- `tests/storage/migrations.test.ts`: `[5, 6]` → `[6, 7]`, `user_version` 6 → 7 at `:125` and `:147`; a new `describe("the cache keeps a transaction's identity")` with "gives a fresh cache the five columns" and "rebuilds a cache stamped at 6: no rows and no sync stamps".
- `tests/storage/diagnostics.test.ts:48` `cacheVersion` 6 → 7; `tests/storage/savings-pot-wire.test.ts:126` `user_version` 6 → 7.
- Existing exact-shape assertions are updated, never deleted.

---

## Implementation order (TDD)

**Step 0 (before any code):** `git status` must be clean on `feat/23-merchant-identity`. `git fetch origin && git log --oneline origin/main -5`. The branch sits at `0d8cc5c` (#43 merged). If `origin/main` moved past it, `git rebase origin/main` (the branch is still empty); if #45 merged (not expected), read "Rebase notes". Baseline: the CI sequence, recording the `tests N` count.

**Commit 1:**
1. AT3 rows, the wire table rows, AT2 (all three `it`s), the migration and round-trip tests, the version bumps → red (and `tsc` red on the builder).
2. `wire.ts` `MERCHANT` → `transaction.ts` fields → builder defaults → mapper (`lastFourDigits`, `textOrNull`, `identityDetails`) → AT3 and wire tests green.
3. Migration `{to: 7}` → `TRANSACTION_COLUMNS` + `ON CONFLICT` → codec both directions → fixture → AT2 and storage tests green.
4. Plan copy to `docs/plans/2026-12-17-merchant-identity-plan.md` (sanitized, see top).
5. CI sequence (below), all four green.

**Commit 2:**
1. AT4 and AT1 → red.
2. `rawDescription`, `formatCard`, `formatMerchant`, `formatDetail` keys, the description → green.
3. Grep: no other formatter or log line reads the five fields (`git grep -n "cardLastFour\|merchantCnpj\|merchantBusinessName\|merchantCnae\|descriptionRaw" src`): only the mapper, codec, domain and `transaction-details.ts`.
4. CI sequence.

**Commit 3:**
1. Research note + `docs/research/README.md` row; ADR-0021; `docs/adr/README.md` (0021 row + the 0001 row note); `README.md`.
2. `humanizer` over every prose change, then grep the changed docs for local machine paths and session notes (none may remain), and `grep -n "{" docs/adr/0021-*.md` finds no template placeholder.
3. Privacy check on the note and ADR: numbers only, no last four, no CNPJ, no merchant or person names, no item/account ids.
4. CI sequence.

No mutation testing (Stryker) in any phase.

## Rebase notes

- **If #45 (`feat/45-spending-groups`) merged before this branch** (not expected): `src/storage/migrations.ts` has #45's DATA `{to: 4}` at the end of `DATA_MIGRATIONS`; keep it and keep our `{to: 7}` at the end of `CACHE_MIGRATIONS` (no number changes). `tests/storage/migrations.test.ts`: keep #45's DATA `user_version` edits next to our CACHE ones. `README.md`, `docs/adr/README.md` (keep 0019/0020, then 0021), `docs/research/README.md`: keep both sides. Re-run the CI sequence after the rebase.
- **Otherwise #45 rebases over us** and inherits CACHE 7 and the five builder defaults; nothing for this branch to do.

## Risks (specific)

- **Upgrade cost.** CACHE 7 drops `cache.db` on the first open after upgrade, so the next tool call walks every connection's full history (3,323 rows, about seven pages at 500, in the measured wallet). That is the same cost #50's `{to: 6}` paid; named in ADR-0021's bad consequences and the PR body. `data.db` (corrections, closing days, the CPF) is untouched.
- **A too-strict `MERCHANT` schema is an outage**, not a missing field: Zod refuses the whole page. Hence `.nullish()` members; AT2's third `it` pins that a wrong type is still refused.
- **Personal data.** The last four is the owner's own card, fine to return to them, never in logs, commits, fixtures or the research note. The commit-2 grep (step 3) and the Finish Line diff check cover it.
- **Column order drift** between `TRANSACTION_COLUMNS` and `transactionValues` would store values in the wrong columns silently. The round-trip test over all fields with five distinct values catches it.
- **#45 overlap** is limited to `migrations.ts`/`migrations.test.ts` (different arrays), `README.md`, the ADR index and maybe `transaction-builder.ts`: textual, one-minute merges.

## Not in scope

Grouping or filtering by card (follow-up issue the parent opens); the card in `listTransactions` or any aggregate; Pluggy's `merchant.name` and `merchant.category`; the counterparty's bank, branch or account number (23-Q5); `paymentType`, `transactionDateTime`, `billPostDate`, `operationTypeAdditionalInfo` (recorded in the note only); editing `docs/adr/0001-stack-and-architecture.md`; `docs/backlog/` (the issue closes through the PR); `CHANGELOG.md` (written at release); anything under `.github/workflows/`; mutation testing.

## Own calls (not covered by Marcus's decisions)

- Output names `merchant.businessName/cnpj/cnae` (Pluggy's names, as in 23-Q2) and domain/column names `merchantBusinessName`/`merchant_business_name` etc.; `descriptionRaw` keeps Pluggy's name, matching `descriptionNorm`.
- Blank handling: `""`/whitespace-only text becomes absent; non-blank text is stored verbatim (CNAE included, no reformatting); the merchant CNPJ is digits only via `toDigits`, like `document`.
- The last four is `toDigits(cardNumber).slice(-4)`; a value with fewer than four digits is kept as is.
- `MERCHANT` members `.nullish()` (absence shape inside `merchant` is unmeasured today).
- ADR-0021 is one decision ("which identity fields we carry and where, on measured coverage"), with 23-Q1/Q2/Q3/Q5's rejected options as its considered options and the replacement table inside it.
- E2e lives in a new `tests/mcp/transaction-identity.test.ts` and the wire-to-store AT in a new `tests/storage/transaction-identity-wire.test.ts`, mirroring `savings-pot-wire.test.ts`; version pins are bumped literally to 7 as `11764f6` did.
- Plan copy committed as `docs/plans/2026-12-17-merchant-identity-plan.md` in commit 1 (repo convention).

---

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket move. Run every step in order without asking.
>
> Never touch `.github/workflows/`. Worktrees share one git stash list: **never `git stash pop`**, and do not use `git stash` to split commits; split by staging files by name, or `git add -p` / patch files when one file spans two commits.

Base branch: `origin/main` · Branch: `feat/23-merchant-identity` · Ticket: GitHub issue `#23` (MarcusXavierr/cata-centavo; no project-board step)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created or modified. Nothing else.

User rule: tests **and** linter before **every** commit (all three, and any fix commit), in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

### Basic Package
1. **Tests:** first the related files: `node --test tests/pluggy/wire.test.ts tests/pluggy/mapper.test.ts tests/storage/migrations.test.ts tests/storage/transactions.test.ts tests/storage/diagnostics.test.ts tests/storage/savings-pot-wire.test.ts tests/storage/transaction-identity-wire.test.ts tests/mcp/tools/transaction-details.test.ts tests/mcp/transaction-identity.test.ts`. Then the full suite as CI runs it: `npm test`, checking that it reports `tests N` with N above zero. All pass (`fail 0`), count above the Step 0 baseline.
2. **Lint / format:** `npm run lint` (CI's `eslint src tests`). While iterating: `npx eslint <changed .ts files> --format ./tools/eslint-formatter-agent.js`. Errors fail (`local/complexity-ceiling` included). `max-lines` (500) is a warning: do not split files for size. No ternaries. CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps` (no cycles, `src/core/` imports nothing from pluggy/storage/mcp, no orphans). Fix every error in code, never with ignores or baselines.
   - N/A: `npm run build` and the `floor` job (build steps); `npm run coverage` (a report); mutation testing (not run unless Marcus asks).

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm the problem is real, comes from this branch, and that the fix respects the project's rules (CLAUDE.md, ADR-0001, ADR-0017, ADR-0021, the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread. Reject any finding that undoes a Marcus decision (23-Q0–Q5), such as adding the card to `listTransactions`, editing ADR-0001, always showing `descriptionRaw`, or storing counterparty bank details, and cite the decision.

Before staging any committed doc (`docs/plans/2026-12-17-merchant-identity-plan.md`, the research note, ADR-0021, both indexes, `README.md`): grep them for local machine paths and session notes and rewrite any hit generically. `git diff origin/main...HEAD | grep -n "get""Transactions\b"` must find only the `Bank` interface method, never the old tool name. `git diff origin/main -- docs/adr/0001-stack-and-architecture.md` must be empty. Added lines containing `***` (masked text) are a stop: `git diff --staged | grep -n '^+.*\*\*\*'` must be empty except intentional Markdown; copy any existing text programmatically, never retype it. The research note and ADR contain counts and percentages only.

4. **Implementation review:** stage the changed files by name (never `git add -A` / `.`). Run `flagrare:implementation-review`. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.
4.2. **Commit the feature:** three commits (Conventional Commits, as in `git log`), each preceded by a green Basic Package. The file sets do not overlap, so split by staging files by name (if a file ever spans two commits, `git add -p`; never `git stash`):
   - **Commit 1:** `feat: keep the card's last four, the raw description and the merchant of each transaction in the cache` (body: CACHE moves to 7, so an existing cache is rebuilt once and the next load walks Pluggy again; data.db untouched; only the last four digits of the card are kept). Files: `src/pluggy/wire.ts`, `src/pluggy/transaction-mapper.ts`, `src/core/transaction.ts`, `src/storage/migrations.ts`, `src/storage/transactions.ts`, `src/storage/transaction-row.ts`, `tests/fakes/transaction-builder.ts`, `tests/fixtures/transactions-page.json`, `tests/pluggy/wire.test.ts`, `tests/pluggy/mapper.test.ts`, `tests/storage/migrations.test.ts`, `tests/storage/transactions.test.ts`, `tests/storage/diagnostics.test.ts`, `tests/storage/savings-pot-wire.test.ts`, `tests/storage/transaction-identity-wire.test.ts` (new), `docs/plans/2026-12-17-merchant-identity-plan.md` (new).
   - **Commit 2:** `feat: show the card, the merchant and a differing raw description in transaction details`. Files: `src/mcp/tools/transaction-details.ts`, `tests/mcp/tools/transaction-details.test.ts`, `tests/mcp/transaction-identity.test.ts` (new).
   - **Commit 3:** `docs: record measured transaction identity coverage and supersede ADR-0001 §12.1's field table` (body: `Closes #23`). Files: `docs/research/2026-12-16-transaction-identity-coverage.md` (new), `docs/research/README.md`, `docs/adr/0021-carry-transaction-identity-on-measured-coverage.md` (new), `docs/adr/README.md`, `README.md`.
   - After the three commits, prove each intermediate tree passes on its own (the working tree is clean, so this is safe): `git checkout --detach HEAD~2` → CI sequence → `git checkout feat/23-merchant-identity~1` → CI sequence → `git checkout feat/23-merchant-identity`. Confirm `git status` shows the branch, clean.
   - Never stage `CHANGELOG.md`, `.github/workflows/`, `docs/adr/0001-stack-and-architecture.md`, `docs/backlog/`, or anything outside these lists without a reason in the report.
5. **Bug review:** load `skill_view(name="plan-finish-line", file_path="reviewer-brief.md")` and run its brief against `git diff origin/main...HEAD`, split into file groups per the brief's size table (pluggy + core / storage / mcp / tests / docs), without consulting this plan or the issue.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** `git push -u fork HEAD` (remote `fork` = `https://github.com/marcusxavier-scrumlaunch/cata-centavo.git`). Then `flagrare:open-pr` as a cross-repo PR shaped like #56 (`gh pr view 56 --repo MarcusXavierr/cata-centavo --json title,body`): body in a PR body file (Summary / Code / Testing, humanized, no local paths), containing `Closes #23` and mentioning: the three new keys and their absence rule; `descriptionRaw` shown only when it differs (never today) and why; `merchant` wired end to end but 0% coverage today, tested with synthetic data; the card in details only, with grouping by card left to a follow-up; CACHE 7 and the one-time full re-walk on upgrade; ADR-0021 superseding §12.1's table with ADR-0001 untouched; the research note (counts only). Then `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:feat/23-merchant-identity --title "feat: show the card and merchant identity Pluggy sends in transaction details" --body-file <pr-body-file>`. If the push is refused, stop after the local commits and report the exact commands.
9. **Ticket:** no board step. Confirm the PR body contains `Closes #23` and record it in the report.
10. **Post-PR verification:** with `N` = the new PR number, `gh pr view N --repo MarcusXavierr/cata-centavo --json closingIssuesReferences,mergeable,statusCheckRollup`. Expect `closingIssuesReferences` to include issue 23 (if empty, fix the body with `gh pr edit N --repo MarcusXavierr/cata-centavo --body-file <pr-body-file>` and re-check). Expect `mergeable` to be `MERGEABLE`; `CONFLICTING` means something landed meanwhile: `git fetch origin && git rebase origin/main` per "Rebase notes", re-run the Basic Package, `git push --force-with-lease fork HEAD`, re-check. Wait for checks (`gh pr checks N --repo MarcusXavierr/cata-centavo --watch`). A red check from this branch gets fixed (Basic Package → `fix:` commit → push). A check that is also red on `origin/main` is reported, not fixed.

Final report: PR URL, `Closes #23` present, `closingIssuesReferences`/`mergeable`/checks state from step 10, test count, each review finding applied or rejected with its reason, every `N/A`.
