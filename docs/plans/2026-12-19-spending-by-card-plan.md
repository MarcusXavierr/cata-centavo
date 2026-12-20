# Spending by card: a `card` axis, a card filter in `match`, and cards the user names. Implementation plan (#57)

**Goal:** answer "how much did the additional card spend?". Three pieces, one PR:

1. Two new `match` conditions, appended last to `CONDITION_KINDS`: `cardLastFour` (4 digits, or `"none"` for rows without a card number) and `card` (the name of a card the user saved). They work wherever `match` does: `listTransactions`, `summarizeTransactions`, `compareSpending`, previews and saved spending groups. There is no separate top-level card filter.
2. Named cards in `data.db` (a DATA migration; user data is never dropped). A named card has a name, a type (`titular` / `adicional` / `virtual`) and a set of `(accountId, lastFour)` members, so a reissued card keeps its history under one name. Four tools: `saveCard`, `updateCard`, `deleteCard` and `listCards`. `listCards` also lists every card number seen in the cache, so the agent can find the numbers it needs to name.
3. A `card` axis for `groupBy` (summarize and compare). It gives one bucket per named card (every member summed in, labelled with the name and type). A card nobody named gets one bucket per account + last four, labelled `"<institution> · <account> · final 1234"`, with `· titular` and `ownCard: true` when the last four equals the account's own number. Rows without a number form one `"sem cartão"` bucket per account. The top 20 by spending are listed and the rest fold into "Outros". One ADR: **0023**.

**Inputs:** issue #57, the intake brief (a live probe recorded as counts only), Marcus's final decisions 57-Q1…Q4 (table below). Branch `feat/57-spending-by-card`, from `origin/main` @ `0262b2e` (release 0.5.0, 2180 tests green).

**Runtime:** a Node that strips types (see `.nvmrc`). A test run that prints `tests 0` ran nothing and counts as a failure. Live Pluggy calls (creds in env) happen only in the throwaway live check below. It lives outside the repo, writes to temp copies, and prints anonymised counts and booleans only. Every test uses synthetic last fours (`1111`, `2222`, `3333`, `4444`, `9999`), invented amounts, generic names ("Cartão da Ana") and fake account ids.

**Naming:** the totals tool is `summarizeTransactions`. The old name (`get` + `Transactions` as one word) must not appear anywhere this branch touches.

---

## Decisions in force (Marcus, final)

| # | Decision |
|---|---|
| 57-Q1 = A | Card selection is a `match` condition: `accountId` + `cardLastFour` (exactly 4 digits after stripping punctuation, or `"none"`). It is appended **last** in `CONDITION_KINDS`, so existing saved groups and preview flag layouts don't change. No separate top-level `card` filter. |
| 57-Q2 = A (revised) | A `card` groupBy axis with one bucket per card (account + last four). A card the user named shows its name; an unnamed card shows `"<institution> · <account> · final 1234"`. Top 20 by spending, the rest summed into "Outros" (the existing cap). Cards the user typed as virtual are **not** folded together, and no card is folded by a row-count heuristic. |
| 57-Q3 = A (revised; changes the issue's wording, which only asked how virtual cards are presented) | The own card is detected automatically: its last four equals `ACCOUNT.number`, read from the wire with no migration. It is labelled `titular` and carries `ownCard: true`. **Plus user-named cards**, persisted in `data.db` by a DATA migration: name (unique, folded like spending-group names) + type `titular`/`adicional`/`virtual` + a set of `(accountId, lastFour)` members. A pair belongs to at most one named card. Tools to create, update, delete and list them. `match` accepts `card: "<name>"`, resolved at query time, so a saved group picks up a newly added member, and a group whose card name was deleted fails clearly (like `unknownMatchAccount`). The axis buckets by named card when a name exists. Pluggy's `creditData.additionalCards` is **not** used (wrong both ways on real data). README "What it cannot see": Pluggy can't tell virtual from physical additional cards, so name them. |
| 57-Q4 = A | Rows without a card number go into one "sem cartão" bucket per account, so each account's buckets add up to its spending (AC1) and the groups add up to the total (ADR-0002). Filterable with `cardLastFour: "none"` + `accountId`. |
| Cross-PR | After #55 merges, an unconnected bill-payment credit with no card number must land in its account's "sem cartão" bucket and the buckets must still add up. If #55 is on `main` when this branch rebases, add that AT (Rebase notes). |
| Shape | One PR, five commits (below), each green on the full CI sequence. ADR **0023** (pre-assigned; never another number, and 0020 stays unused). DATA migration `to: 5`. No CACHE migration: `card_last_four` already exists (CACHE 7) and keeps its meaning, and account fields are read live. |

## What exploration established (grounding)

- **Axes.** `GROUP_BY` + `AXES` in `src/core/aggregate.ts:11,59`. Each axis is `{ key(row) → string | null, name(rows), compare, capped }`. `groupRows` keys a `Map<string | null, GroupState>`, so an opaque composite key string needs no engine change. `capGroups`/`GROUP_CAP` (`src/core/group-cap.ts`) fold capped axes at 20. `compareSpending` (`src/core/compare-spending.ts:106`) full-outer-joins two periods by `key`. The zod enums are `z.enum(GROUP_BY)` (`transactions.ts:37`, `compare-spending.ts:36`). `tests/mcp/server.test.ts:103,105` pins both `groupBy` enums and `:70` pins the tool list.
- **Stamps on `CountedTransaction`.** `billMonth` and `billPayment` are optional fields stamped onto rows by `readSpendingPeriod` (`src/mcp/tools/spending-period.ts:96`, `withBillPayments`). It is the one read summarize, compare, preview and the group reads share (ADR-0006/0016), so a `namedCard` stamp added there reaches every total.
- **Output.** `KEY_FIELDS` (one field name per axis) and `LABELS` (`src/mcp/tools/transactions-format.ts:12,26`). `formatGroup` writes `{[KEY_FIELDS[axis]]: key, label, …money}`, and `serializeChange` (`compare-spending-format.ts:72`) does the same. `labelOf(groupBy, group, accounts)` has three call sites: `formatCard`, `formatGroup` and `serializeChange`. A card bucket needs several key fields (`accountId` + `lastFour`, or `card` + `cardType`), so "one key field" becomes "the key's fields", shared by both formatters. `prune()` strips `null`, so an absent `lastFour` is absent on the wire.
- **Match.** `CONDITION_KINDS` / `ConditionValues` / `NORMALIZERS` (`src/core/transaction-match.ts:24-71`), `CONDITION_SQL` (`src/storage/match-sql.ts:16`, each fragment wrapped in `COALESCE(…, 0)`), `ruleInput` (strict) and `MATCH_DESCRIPTION` (`src/mcp/tools/match-input.ts`). Conditions run in the **outer** query over the CTE `derived`, both in `buildQuery` (`SELECT * FROM derived WHERE …`) and in `flagMatch` (`SELECT *, flags FROM derived`) in `src/storage/transactions.ts:150,175`. `category: "none"` is the existing sentinel precedent.
- **data.db is on the same connection.** `openDatabases` attaches `data.db` as `userdata` (`src/storage/db.ts`), and `DERIVED_COLUMNS` already reads `userdata.*` in correlated subqueries. A `card` condition can be an `EXISTS` over `userdata` tables, so it resolves at query time with no expansion step. An in-memory cache replays `DATA_MIGRATIONS` with `CREATE TABLE ` rewritten to `CREATE TABLE userdata.` (so uniqueness must be column/table constraints, never `CREATE UNIQUE INDEX`, per the docblock at `migrations.ts:178`). The latest DATA migration is `to: 4` (`spending_groups`), and `tests/storage/migrations.test.ts:108,225` pins `4`.
- **Account checks.** `unknownMatchAccount` / `spendingGuards` (`src/mcp/tools/transaction-guards.ts:66,95`) are called from summarize, compare, list, preview and `spending-groups.ts:145`. `savedMatch(stored, accounts | null)` (`spending-group-reads.ts:28`) has six call sites: status, list, update, overlap and `findGroup`. A new optional condition stays backward compatible with stored matches.
- **Accounts are read live, not cached.** `ACCOUNT` (`src/pluggy/wire.ts:86`) drops `number` today. `toAccount`/`toCreditDetails` are in `src/pluggy/mapper.ts`. `CreditDetails` is in `src/core/account.ts:34`. `lastFourDigits`/`toDigits` are in `src/pluggy/transaction-mapper.ts:126`; reuse the same rule (digits only, last 4).
- **Spending-group tool style** (`src/mcp/tools/spending-groups.ts`): `save`/`update`/`delete`/`list` by id, `begin()` parses then resolves the store, `nameTaken`, ids `grp_` + 12 hex digits, and names folded by `spendingGroupNameKey` (`src/core/spending-groups.ts:14`). Closing days use `set`/`delete`/`list` keyed by account, because they have no identity of their own.
- **Cycles are forbidden** (`.dependency-cruiser.js` `no-cycles`, `core-imports-no-infrastructure`). `aggregate.ts` will import the card bucket key, and `spending-groups.ts` imports `aggregate.ts`, so the name fold cannot stay in `spending-groups.ts` if `cards.ts` needs it (Design, commit 3).
- **Wiring:** `src/bin/main.ts:259` builds the stores. `Source`/`ToolDeps`/`toolDeps` live in `src/mcp/source.ts`, `src/mcp/tools/result.ts` and `src/mcp/server.ts:80`. `tests/fakes/fake-source.ts` builds real stores on the in-memory DB with `userdata` attached. `SERVER_INSTRUCTIONS` (`src/mcp/instructions.ts`) mentions spending groups and is not a #55 hotspot.
- **Probe facts (described, no values):** in every account with card numbers, exactly one last four equals the account number. No last four was seen on two accounts, but account + last four stays the key, because a collision is possible. Rows without a number on connected cards are bill-payment credits, and some connectors send no card numbers at all. `additionalCards` is wrong in both directions.

---

## Design

### Commit 1: `cardLastFour` in `match`

- **`src/core/transaction-match.ts`:** `ConditionValues.cardLastFour: string` (4 digits or `"none"`). `CONDITION_KINDS` gains `"cardLastFour"` **after `"amount"`**. `NORMALIZERS` gets `["cardLastFour", (value) => value === "none" ? value : digitsOf(value)]`, written without a ternary (an `if`), as the repo style requires. New `cardLastFourProblem(value)`: `null` for `"none"` or exactly 4 digits after stripping punctuation, else `'must be the last 4 digits of a card, or "none" for rows without a card number'`.
- **`src/storage/match-sql.ts`:** `cardLastFour: cardLastFourSql`. `"none"` becomes `card_last_four IS NULL`, anything else `card_last_four = ?`. `COALESCE` keeps an exclusion honest on bank rows, whose `card_last_four` is NULL.
- **`src/mcp/tools/match-input.ts`:** `cardLastFour: checked(cardLastFourProblem).optional()` in `ruleInput`. `MATCH_DESCRIPTION` gains one clause in the condition list and one sentence: "`cardLastFour` is a card's last 4 digits, or `\"none\"` for rows without a card number, which also catches every checking-account row; pair it with `accountId` to pin one card." Edit it in place, appending to the condition list. The string is not shared with #55's sentences.
- Also in commit 1: the sanitised plan copy.

### Commit 2: the own card's last four from the account

- **`src/pluggy/wire.ts`:** `ACCOUNT` gains `number: z.string().nullish()`. `creditData.additionalCards` stays unread (Q3).
- **`src/core/account.ts`:** `CreditDetails` gains `readonly ownCardLastFour: string | null`, with a docblock saying it is the last four of the account's own number, which identify the account owner's card (ADR-0023), and that only the last four are kept.
- **`src/pluggy/mapper.ts`:** `toCreditDetails(account.creditData, account.number)` sets `ownCardLastFour` to the digits of `number`, last 4, `null` when absent or digit-less. Move `lastFourDigits` out of `transaction-mapper.ts` into `src/pluggy/money.ts`, or export it from where it is; pick the smaller diff, and don't create a new module just to hold it. A CREDIT account without `creditData` has no `CreditDetails`, so no holder is detected there (stated in the ADR).
- **Fakes/literals:** `account()` in `tests/fakes/fake-bank.ts` defaults `ownCardLastFour: null`. Every `CreditDetails` literal that `tsc` flags gains it. `getAccounts` output is unchanged; the own-card signal only feeds labels and `listCards`.

### Commit 3: named cards, their tools, and `card` in `match`

- **`src/core/name-key.ts` (new):** `nameKey(name)`, the existing fold (NFD, strip accents, lowercase, collapse whitespace, trim), **moved** from `spendingGroupNameKey`. All callers are renamed (`src/core/spending-groups.ts`, `src/mcp/tools/spending-group-reads.ts`, `spending-groups-status.ts`, `spending-groups.ts`, plus their three test files), so the fold has one home with no alias and no pass-through. The move is needed because the fold can't stay in `spending-groups.ts` without a dependency cycle (`aggregate → cards → spending-groups → aggregate`).
- **`src/core/cards.ts` (new, pure; it must not import `aggregate.ts`):**
  - `CARD_TYPES = { own: "titular", additional: "adicional", virtual: "virtual" } as const` and `CardType`. The values are Portuguese because they are user-facing labels, like "Outros" and "sem cartão". Read back from storage through a `ReadonlySet<string>` check (`isCardType`), never through an object indexed by a stored string.
  - `CardMember = { accountId, lastFour }`. `NamedCard = { id, name, type, members, createdAt, updatedAt }`. `NamedCardRef = Pick<NamedCard, "id" | "name" | "type">`.
  - `markNamedCards(rows, cards)` stamps `namedCard: NamedCardRef` on each row whose `(accountId, cardLastFour)` is a member, through a `Map` keyed `` `${accountId}\u0000${lastFour}` ``. It is generic over a row type with `accountId`, `cardLastFour` and optional `namedCard`, so `cards.ts` doesn't need `CountedTransaction`.
  - `cardBucketKey(row)` returns `JSON.stringify(["named", id])` for a stamped row and `JSON.stringify(["card", accountId, cardLastFour])` otherwise (`null` last four for the "sem cartão" bucket). `cardBucket(key)` decodes it to `{ kind: "named", cardId } | { kind: "card", accountId, lastFour: string | null }` and throws on a key it didn't write. Both live together, so the format is defined in one place and never parsed from user input.
  - `isOwnCard(account, lastFour)` checks `account.credit?.ownCardLastFour === lastFour` with a non-null `lastFour`.
  - `renameCardInMatchJson(json, fromKey, toKey): string | null` and `matchNamesCard(json, key): boolean`. These are pure string → JSON → string helpers over a stored match's `any`/`exclude` rules (no validation; the read path revalidates).
- **`src/core/transaction-match.ts`:** `ConditionValues.card: string`. `CONDITION_KINDS` gains `"card"` **after `"cardLastFour"`**. `NORMALIZERS` gets `["card", nameKey]`, so a saved match stores the folded name, just as `text` is stored normalized. Accent and case don't matter.
- **`src/storage/match-sql.ts`:** `card: (value) => ({ sql: "EXISTS (SELECT 1 FROM userdata.named_card_members m JOIN userdata.named_cards c ON c.id = m.card_id WHERE c.name_key = ? AND m.account_id = derived.account_id AND m.last_four = derived.card_last_four)", parameters: [value] })`. The outer columns are qualified with `derived.`, because `m` has an `account_id` too. Because it is resolved at query time, adding a member changes what a saved group catches with no rewrite. The docblock says every query that applies `match` must select `FROM derived`.
- **`src/storage/migrations.ts`, DATA `to: 5`** (the docblock's list of what lives here gains "named cards"):
  ```sql
  CREATE TABLE named_cards (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE named_card_members (
    account_id TEXT NOT NULL,
    last_four TEXT NOT NULL,
    card_id TEXT NOT NULL,
    PRIMARY KEY (account_id, last_four)
  ) WITHOUT ROWID;
  ```
  Uniqueness is declared on the columns (the in-memory replay rule). The primary key enforces "a pair belongs to at most one named card". There is no foreign key: the store deletes members in the same transaction as the card, which works the same in the attached and in-memory schemas.
- **`src/storage/named-cards.ts` (new, molded on `spending-groups.ts`):** `createNamedCardStore(db, clock, newId = randomCardId)`, with ids `card_` + 12 hex digits. `list()` orders by `name_key` with members ordered by account then last four. Also `byId`, `byNameKey`, `memberOwner(accountId, lastFour)`, `insert(fields)`, `update(id, fields)` and `delete(id)`. `insert`/`update`/`delete` each run in `BEGIN … COMMIT` with `ROLLBACK` on error. `update` replaces the whole member set. **When `name_key` changes, the same transaction rewrites every `userdata.spending_groups.match_json` that names the old key**, using `renameCardInMatchJson` and bumping `updated_at`, and returns the names of the groups it rewrote. `delete` returns `{ deleted, groupsNaming }` (groups whose match still names the card, via `matchNamesCard`). They are left as they are and from then on carry a `problem`.
- **`src/core/contracts.ts`:** `NamedCardStore` and `NamedCardFields = { name, nameKey, type, members }`. **`src/mcp/source.ts`, `src/mcp/tools/result.ts`, `src/mcp/server.ts`, `src/bin/main.ts`, `tests/fakes/fake-source.ts`:** a `namedCards` store next to `spendingGroups` (optional on `Source`, `null` in `ToolDeps` when the source is broken).
- **Card names in the guards.** `unknownMatchCard(match, cardNameKeys)` sits next to `unknownMatchAccount` and returns `match.<path>.card is not a named card; listCards shows them`. `spendingGuards(log, startedAt, loaded, match, cardNameKeys)` runs it right after the account check. `savedMatch(stored, known)` takes `known: { accounts, cardNameKeys } | null` and reports the same problem, so `listSpendingGroups`/`getSpendingGroupsStatus` show it and `group: "<name>"` is refused. All call sites pass `nameKeysOf(deps.namedCards)`, a small helper in `transaction-guards.ts`, which is empty when the store is unavailable.
- **`src/mcp/tools/cards.ts` (new; `cards-format.ts` only if the file nears 500 code lines).** These follow the spending-group tools' shape (`begin`, a store resolution, refusals through `finishToolError`, `guarded`):
  - **`saveCard`** `{ name (trim, 1–60), type: enum(titular|adicional|virtual), cards: [{ accountId, lastFour (4 digits after punctuation) }] (1–20) }`. It loads accounts through `reader.load` and refuses an `accountId` that isn't a connected CREDIT account, a pair repeated in the list, a pair another named card owns (naming that card and its id), or a name another card folds to. It returns `{ created: true, card }`. A pair need not have rows yet, since a new card may not have been used.
  - **`updateCard`** `{ id, name?, type?, cards? }`. `cards` replaces the whole set, and the same checks apply (a pair owned by *this* card is fine). It returns `{ card }`, plus `groupsRenamed: [names]` when a rename rewrote saved groups.
  - **`deleteCard`** `{ id }` returns `{ id, deleted }`, plus `groupsNaming: [names]` (those groups now carry a problem; fix them with `updateSpendingGroup`). Transactions are never touched.
  - **`listCards`** `{}`: loads accounts, then returns `namedCards` (each `{ id, name, type, members: [{ accountId, lastFour }], createdAt, updatedAt }`) and `cards`, every card number seen in the cache on a connected CREDIT account: `{ accountId, account: "<institution> · <name>", lastFour, rows, firstSeen, lastSeen, ownCard: true?, name?, type? }`. It is sorted by account label, then rows descending. Rows without a number appear once per account with `lastFour` absent.
  - New reader/store method **`cardsSeen(accountIds)`**, a single `SELECT account_id, card_last_four, COUNT(*), MIN(local_date), MAX(local_date) FROM transactions WHERE account_id IN (…) GROUP BY account_id, card_last_four`. It goes on `TransactionStore` and `TransactionReader` (a direct delegate, like `dataThrough`), and the new contract field gets a docblock.
  - **Tool names:** `saveCard`/`updateCard`/`deleteCard`/`listCards` follow the spending-group verbs. Those apply to user-owned records with their own id, and a named card is one (`set…` is for upserts keyed by something else, like `setClosingDay` by account). The noun is the user's word, "card". Registered at the **end** of `REGISTRARS`, after `getSpendingGroupsStatus`, so the tool list grows by appending.
  - Descriptions follow the three-part house style (what / Use this tool when / Returns). They are humanized, and `saveCard` says to call `listCards` first to find the numbers.
- **`MATCH_DESCRIPTION`:** add "`card` (the name of a card saved with `saveCard`, covering every number saved under it)" to the condition list.
- **`SERVER_INSTRUCTIONS`:** add one sentence: "Card purchases can be grouped or filtered by card. Call `listCards` to see the numbers and the names the user gave them, and save a name with `saveCard` when the user says whose a card is."

### Commit 4: the `card` axis

- **`src/core/aggregate.ts`:** `GROUP_BY.card = "card"`, added last. `AXES.card = { key: cardBucketKey, name: unnamed, compare: bySpending, capped: true }`. `CountedTransaction` gains `readonly namedCard?: NamedCardRef` (docblock: stamped by the read from the user's named cards, ADR-0023). Nothing in `classify`/`RULES` changes (#55's hunk).
- **`src/mcp/tools/spending-period.ts`:** `SpendingPeriodOptions.namedCards?: readonly NamedCard[]`. The `read` closure stamps with `markNamedCards` after `withBillPayments`, so the subcategory-gap read is stamped the same way. Summarize and compare pass `deps.namedCards?.list() ?? []`. Preview and the group reads leave it out, because they never group by card, and the docblock says only the card axis reads the stamp. No change to bill attribution: the axis only keys rows, so it behaves the same under `cardsBy: "bill"` and `"date"`.
- **Formatters.** `KEY_FIELDS` becomes `keyFieldsOf(groupBy, group, context)`. For the six existing axes it returns `{ [field]: key }` exactly as now. For `card`:
  - named: `{ card: name, cardType: type }`;
  - unnamed: `{ accountId, lastFour, ownCard: true }`, where `lastFour` is `null` for the no-card bucket and pruned, and `ownCard` appears only when `isOwnCard`.

  `LABELS`/`labelOf` take a `LabelContext = { accounts, namedCards }` instead of `accounts`. Their three call sites are `formatCard`, `formatGroup` and `serializeChange`. `cardLabel` gives `"<name> · <type>"` for a named card, `"<institution> · <account> · final 1234"` (plus `" · titular"` for the own card) for an unnamed one, and `"<institution> · <account> · sem cartão"` for the no-card bucket. `FormatResponseOptions` and `SerializeComparisonOptions` gain `namedCards`. "Outros" stays as it is.
- **Descriptions** (one sentence group each, appended after the existing grouping sentence; existing sentences untouched; humanized):
  - `summarizeTransactions`: add `card` to the `groupBy` list. Then: "`groupBy: \"card\"` gives one group per card. A card the user named is one group with `card` and `cardType`, summing every number saved under it. Any other card is `accountId` plus `lastFour`, with `ownCard: true` on the account owner's own card. Rows without a card number (bill payments, checking accounts) make one group per account without `lastFour`. The 20 cards that spent most are listed and the rest fold into Outros. To total one card, pass `match` with `{ \"accountId\": …, \"cardLastFour\": … }` or `{ \"card\": \"<name>\" }`."
  - `compareSpending`: "`groupBy: \"card\"` compares card by card, with the same keys as `summarizeTransactions`."
- **Sizes after the change (code lines, approx.):** `aggregate.ts` 266 → 270, `transactions-format.ts` 162 → 200, `compare-spending-format.ts` 80 → 82, `transaction-match.ts` 232 → 255, `match-sql.ts` 113 → 125, new `cards.ts` (core) ~110, new `storage/named-cards.ts` ~150, new `tools/cards.ts` ~330, `contracts.ts` 250 → 275. All under 500; no file is split for size (ADR-0017).

### Commit 5: ADR and README

- **`docs/adr/0023-group-and-filter-spending-by-card.md`** (MADR default template, `status: accepted`, `date: 2026-12-19`, `decision-makers: Marcus Xavier`). Title: "Group and filter spending by card, keyed by account and last four or by a name the user gives (refines 0002, 0015 and 0019; builds on 0021)". One decision: what identifies a card in totals and filters. Its parts can't be chosen apart, because the key, the filter and the label must agree.
  - Context: the issue, with the probe described in words and no personal values (several cards per account, a single-use virtual tail, Pluggy's additional-card list wrong both ways, own card = account number on every numbered account).
  - Drivers: buckets add up per account and overall (ADR-0002); every bucket can be filtered back exactly; the same answer whatever the date range (compare joins by key, ADR-0006); no guessing which card is virtual; user data survives a cache rebuild.
  - Decision: the bucket key (named card, else account + last four, else the account's no-card bucket); the cap at 20 with "Outros"; the own-card signal from `ACCOUNT.number`; named cards in `data.db` (type, member set, unique folded name, one owner per pair, rename rewrites saved groups' references, delete leaves them with a problem); the filter as two `match` conditions appended last, with `card` resolved in SQL at query time.
  - Considered options, each with its strongest argument and its cost:
    * a top-level `card` filter: easiest to type, but a second spelling that can't be saved, combined or excluded;
    * last four alone as the key: shorter, but a collision across accounts would merge two people's cards;
    * fold "virtual-looking" cards (few rows, or not on Pluggy's list): tidiest, but it misfiles a real second card that isn't on the list, and the bucket would depend on the date range, which breaks compare;
    * uncapped buckets: fully transparent, but the response grows without bound as single-use cards pile up;
    * label from `creditData.additionalCards`: matches the issue's wording, but is wrong both ways on real data;
    * drop rows without a number, or use one shared no-card bucket: a shorter list, but the groups stop adding up;
    * resolve `card` names into account + last-four rules before SQL: no `userdata` read in the match, but a saved group would freeze its members, and the preview's per-rule flags would no longer line up with what the user wrote;
    * store the card's id in a saved match: survives a rename for free, but the user and the agent refer to cards by name, and the saved match would show an opaque id.
  - Consequences:
    * Good: "how much did Ana's card spend" is one call; every bucket can be filtered back; reissued numbers stay summed; own card known with no setup.
    * Bad: with no account filter, checking accounts appear as "sem cartão" buckets in a by-card answer; a card is only known as virtual or additional if the user names it; a CREDIT account without `creditData` gets no own-card mark; deleting a name breaks the groups that use it until they are updated; renaming rewrites saved groups' matches, a write the user didn't make directly; the `card` condition reads `userdata` inside the match SQL, so a query that applies `match` must select from `derived`; a stored match from this version read by an older server shows a `problem` (documented in ADR-0019).
    * Neutral: no CACHE migration; `getAccounts` output unchanged.
  - Confirmation: the acceptance tests below.
- **`docs/adr/README.md`:** append one row (0023, accepted) at the end of the table, nothing else. If #55's 0022 row is already there, 0023 goes below it.
- **`README.md`:**
  - In the Tools list, add `card` to the `summarizeTransactions` axes line and `card`/last four to the `match` conditions line, then add four bullets for `saveCard`/`updateCard`/`deleteCard`/`listCards` after the spending-group bullets.
  - A short "Cards" paragraph before "What it cannot see": spending by card, the own card detected from the account number, naming a card once ("cartão da Ana", adicional) and using the name in `match` and saved groups.
  - **What it cannot see:** one bullet saying Pluggy doesn't say whether a card that isn't the account owner's is an additional physical card or a virtual one, nor whose it is; name it with `saveCard`, and a reissued card can join the same name. Also say that a connector that sends no card numbers puts all of that account's spending in "sem cartão".
  - Humanize all of it.

### Design patterns

- **Repository** (`storage/named-cards.ts` behind `NamedCardStore` in `core/contracts.ts`): the tools and the read see named cards as a list. The transaction that keeps members and the saved groups' references consistent lives in one place.
- **Specification evaluated in SQL** (the two new `CONDITION_SQL` entries): a condition's meaning is defined once, and the filter and the preview flags reuse it (ADR-0015). The `card` condition resolves the name at query time, which gives saved groups "add a member and it just works" for free.
- **Decorator-by-stamp** (`markNamedCards` in `readSpendingPeriod`, like `billPayment`): the shared read decorates rows with their named card, so the axis stays a one-line key and every tool that totals sees the same membership.
- **Encode/decode pair for the bucket key** (`cardBucketKey`/`cardBucket` in one module): the engine keeps one opaque string key per group, and the formatter recovers the parts without a second lookup table drifting from the key.
- No pattern in the wire/mapper part: one field through an existing pipeline.

---

## Acceptance tests (write first, red → green)

Behaviour-first against public surfaces: MCP tool calls over `InMemoryTransport` on `createServer({ source: fakeSource(...) })` and their JSON, the real stores on real temp files, and the real Pluggy client from JSON. Fakes only at the Pluggy HTTP boundary and the clock. Absent keys are asserted absent (`!("lastFour" in g)`), never `null`. New ATs go in **new files** to stay off the `server.test.ts` and `transactions.test.ts` hotspots.

Fixture used by AT1/AT2 (synthetic): card account `card-a` (CREDIT, `ownCardLastFour: "1111"`) with November rows on `1111` (own card, 3 purchases), `2222` (2 purchases), `3333` (1 purchase), `4444` (1 purchase, single-use) and one bill-payment credit with no number. Card account `card-b` (CREDIT, no `creditData`) with rows on `9999`. Checking account `chk` with a purchase and a PIX. October: rows on `1111` and `2222` only.

**AT1 (e2e, assembled server): "Spending grouped by card gives one bucket per card that adds up per account and overall, labels the own card, gives each account a 'sem cartão' bucket, and every bucket filters back to exactly its rows."** New `tests/mcp/spending-by-card.test.ts`.
- `summarizeTransactions` Nov `groupBy: "card"`: `card-a` has buckets `1111` (label ends `· final 1111 · titular`, `ownCard: true`), `2222`, `3333`, `4444` (no `ownCard` key) and a "sem cartão" bucket (no `lastFour`, label ends `· sem cartão`). `card-b` has `9999` with no `holder`, and `chk` has one "sem cartão" bucket. Σ of `card-a`'s buckets' `spent` equals `summarizeTransactions` with `match: {any: [{accountId: "card-a"}]}` (AC1), and Σ of all buckets equals top-level `spent` and `received`. Under `cardsBy: "bill"` and `"date"` alike.
- With 22 single-use numbers on `card-a` (a second fixture), 20 keyed buckets + "Outros", and the sums still hold.
- For each `card-a` bucket, `listTransactions` with `match: {any: [{accountId: "card-a", cardLastFour: <lastFour or "none">}]}` returns exactly that bucket's `count` and only rows with that last four (AC2). `summarizeTransactions` with the same match gives the bucket's `spent`. `cardLastFour: "1111"` with punctuation (`" 1-111"`, normalised) behaves the same. `exclude: [{cardLastFour: "2222"}]` keeps `chk`'s rows.
- `compareSpending` Oct vs Nov `groupBy: "card"`: the `1111` group carries `spentA`/`spentB` joined by key, with `accountId`/`lastFour`/`ownCard`/`label` like summarize's; `3333` is `new`.
- `cardLastFour: "12345"` and `"12a4"` are refused with the path `match.any.0.cardLastFour`.

**AT2 (e2e, assembled server): "A card the user names once is one bucket under its name and type, summing every number saved under it, can be filtered by name in any tool and in a saved group, picks up a number added later, survives a rename, and a deleted name fails clearly."** Same new file.
- `listCards`: `cards` lists `card-a`'s `1111` (`ownCard: true`, `rows: 4` across both months), `2222`, `3333`, `4444` and its no-number row (no `lastFour`), plus `card-b`'s `9999`. No `name` keys yet, and `namedCards` is empty.
- `saveCard {name: "Cartão da Ana", type: "adicional", cards: [{card-a, 2222}, {card-a, 3333}]}` → `created: true`. `listCards` now shows `name`/`type` on both. Summarize `groupBy: "card"` shows one bucket `{card: "Cartão da Ana", cardType: "adicional", label: "Cartão da Ana · adicional"}` whose `spent` = 2222 + 3333, with no `2222`/`3333` buckets left, and the sums still hold.
- `match: {any: [{card: "cartao da ana"}]}` (accent/case folded) gives the same `spent` in summarize and the same rows in `listTransactions`. `saveSpendingGroup` with that match → `getSpendingGroupsStatus`/`summarizeTransactions {group}` give that total.
- `updateCard` adds `{card-a, 4444}`: the saved group's total grows by 4444's spending with no change to the group, and its `listSpendingGroups` entry is identical.
- `updateCard` renames to "Cartão da Bia" → `groupsRenamed` names the group, `summarizeTransactions {group}` still works, and `match: {card: "Cartão da Ana"}` is now refused (`match.any.0.card is not a named card`).
- Refusals: `saveCard` with `{card-a, 2222}` again (owned) names "Cartão da Bia"; a name that folds to an existing one; `accountId: "chk"` (not a card); an unknown account; a repeated pair.
- `deleteCard` → `groupsNaming` names the group. `listSpendingGroups` shows its `problem`, `summarizeTransactions {group}` is refused with a message naming the group and the missing card, and summarize `groupBy: "card"` is back to per-number buckets.
- The automatic own-card label survives naming another card. A user-named `titular` card shows `cardType: "titular"`.

**AT3 (integration, real files): "Named cards are user data: the DATA migration keeps everything already saved, names survive a cache rebuild, and one number belongs to one name even below the tools."** New `tests/storage/named-cards.test.ts`, with `openDatabases` on `tmpdir()` files (`migrations.test.ts` `stampAt` pattern).
- A `data.db` stamped at 4 holding a spending group, an override and a closing day opens at 5 with all three intact and the two new tables present. An in-memory cache gets both tables under `userdata`, with `name_key` unique and the `(account_id, last_four)` primary key.
- Save a named card, delete `cache.db` (rebuild), reopen: the card and its members are there, and `store.query` with `match: {any: [{card: <key>}]}` over freshly inserted rows catches them.
- Inserting a pair another card owns throws (constraint backstop). `delete` removes the members in the same transaction, so a new card can take the pair. A rename rewrites only the groups whose match names the old key (two groups, one with `card`, one without; only the first changes, with `updated_at` bumped). A failure mid-rename rolls back both tables.

**AT4 (integration, from Pluggy's JSON): "The own card's last four come from the account's number, and only the last four are kept."** `tests/pluggy/mapper.test.ts` and `tests/pluggy/wire.test.ts` (extended), plus the real client through `fakeFetch` → `createPluggyClient().getAccounts`:
- `number: "1111"` → `credit.ownCardLastFour: "1111"`; `"0001234-5678"` → `"5678"`; absent/`null`/digit-less → `null`; a BANK account keeps `credit: null`; `number: 42` fails the page (`ResponseShapeError`); `additionalCards` in the payload changes nothing.
- `getAccounts`' tool output is deep-equal to before (no new key).

**AT5 (core + SQL): "The new conditions leave every existing match unchanged and mean the same in the filter and the preview; the card key puts every row in exactly one bucket."** `tests/core/transaction-match.test.ts`, `tests/storage/match.test.ts`, `tests/core/cards.test.ts` (new), `tests/core/aggregate.test.ts` (extended), `tests/mcp/tools/preview-spending-group.test.ts` (extended):
- `conditionLayout` of an existing match (every old kind) is identical to today's; `CONDITION_KINDS` ends `…, "amount", "cardLastFour", "card"`. This regression proof goes green before the change.
- `normalizeMatch` keeps `"none"`, strips punctuation from last fours and folds `card` names; `cardLastFourProblem` table.
- SQL: `cardLastFour: "none"` catches NULL rows only; an exclusion on `cardLastFour` keeps bank rows (COALESCE); `card` catches exactly the members, and after a member is inserted the same compiled match catches the new rows; an unknown name catches nothing.
- `previewSpendingGroup` with `{accountId: "card-a", cardLastFour: "2222"}` reports a `card-a` row on `1111` as a partial miss naming `cardLastFour`.
- `cardBucket(cardBucketKey(row))` round-trips for named, numbered and no-number rows, and throws on a foreign key. `groupRows(…, "card")`: Σ buckets = totals; a stamped row never lands in its number's bucket; ordering is by spending.

Supporting tests (required, not ATs): `tests/core/name-key.test.ts`, which moves the existing fold cases from `tests/core/spending-groups.test.ts`; `tests/storage/migrations.test.ts` (pinned DATA version 4 → 5, `migrates a data file at 4 to 5`); `tests/mcp/server.test.ts`, which appends the four tool names at the end of the list and `"card"` to both `groupBy` enums (the only edits there); `tests/mcp/tools/transactions.test.ts` and `compare-spending.test.ts`, appended at the end of their describes (descriptions mention `card`, `cardLastFour` and `listCards`, and never the old tool name); `tests/mcp/tools/match-input.test.ts` (the two conditions); `tests/mcp/tools/spending-groups.test.ts` and `spending-groups-status.test.ts` (an unknown `card` in a stored match is a `problem`, with the name-key rename applied). Existing exact-shape assertions are updated, never deleted.

---

## Implementation order (TDD)

**Step 0 (before any code):** `git fetch origin && git log --oneline origin/main -5`. If #55 has merged, `git rebase origin/main` now. The branch is empty, so this is clean. Then follow Rebase notes for the cross-PR AT. Baseline: `npm test` → 2180 passing (or the post-rebase count). Confirm that no merged change took DATA `to: 5`; if one did, use the next number and say so in the PR body.

**Commit 1:** AT5's layout regression (green on unchanged code) → AT5 condition/SQL parts and AT1's filter parts for `cardLastFour` (red) → `transaction-match.ts`, `match-sql.ts`, `match-input.ts` → plan copy → CI sequence → `feat: filter transactions by a card's last four digits in match`.

**Commit 2:** AT4 red → wire, `CreditDetails.ownCardLastFour`, mapper, fakes/literals → CI sequence → `feat: read the own card's last four from the account number`.

**Commit 3:**
1. `name-key.ts` move plus the rename across the seven files; the suite stays green (pure refactor).
2. AT3 and AT2's naming/filter/group parts (the parts that need no axis) → red.
3. DATA `to: 5`, `storage/named-cards.ts`, contracts and wiring (main, source, deps, fake source).
4. `core/cards.ts` (minus the bucket key), the `card` condition (core + SQL + zod), `unknownMatchCard`, the `spendingGuards`/`savedMatch` parameter at every call site.
5. `cardsSeen`, `tools/cards.ts`, registration, `SERVER_INSTRUCTIONS`.
6. CI sequence → `feat: name cards and select them by name in match`.

**Commit 4:** AT1's grouping parts, AT2's bucket parts and AT5's bucket-key parts → red → `GROUP_BY.card`, `AXES.card`, `cardBucketKey`/`cardBucket`, the `namedCard` stamp in `readSpendingPeriod`, `keyFieldsOf`/`LabelContext`/`cardLabel` in both formatters, descriptions, `server.test.ts` enums → CI sequence → `feat: group spending by card`.

**Commit 5:** ADR-0023, the index row, README; run `humanizer` over every prose change, the tool descriptions and the instructions sentence → CI sequence → `docs: record how spending is grouped and filtered by card` (body: `Closes #57`).

**Live AC check (after commit 4, before the Finish Line; nothing committed).** A throwaway script outside the repo spawns `node src/bin/cata-centavo.ts` through the MCP SDK's `StdioClientTransport`, with a fresh `XDG_CACHE_HOME` and an `XDG_DATA_HOME` holding a **copy** of the real `data.db`, migrated to 5 there (the real one is never opened). It calls `listCards` and `summarizeTransactions` `groupBy: "card"` over the last 12 full months, then per card account the same with `match: {any: [{accountId}]}` and each bucket's own match. It prints **booleans and counts only**:
- per account: bucket count; Σ buckets = account spent; each bucket's match total = bucket spent;
- own-card buckets per numbered account (expect exactly 1);
- "sem cartão" rows per account;
- whether "Outros" appeared.

Then it saves a throwaway named card in the copy over the second-largest number of one account and checks that the bucket count drops by one and the sums still hold. Delete the temp dir afterwards. If the live check disagrees with the ATs, stop and report.

No mutation testing in any phase.

## Rebase notes (exact)

- **#55** (`fix/55-unconnected-bill-payments`) merges first. Expected conflicts:
  - the one-line description strings in `src/mcp/tools/transactions.ts` and `compare-spending.ts`: keep #55's wording and re-append this branch's card sentences after the grouping sentence;
  - `README.md` limitation bullets, which sit next to each other: keep both;
  - `docs/adr/README.md`: 0022 above 0023;
  - append-only conflicts at the end of describes in shared test files.

  #55 adds a CACHE migration (`CACHE_MIGRATIONS`), and this branch adds DATA `to: 5`: different arrays, so no conflict. If #55 changed `spendingGuards`' or `savedMatch`'s signature, merge both parameters. Never touch `RULES`/`classify`.
- **Cross-PR AT** (add during the rebase if #55 is on `main`): in `tests/mcp/spending-by-card.test.ts`, a checking debit paying a card that isn't connected, plus a credit with no card number on `card-a` that #55 counts as `received`. The credit must land in `card-a`'s "sem cartão" bucket, and Σ buckets = top level for both `spent` and `received`. If #55 isn't merged when the PR opens, list this as a follow-up in the PR body.

## Risks (specific)

- **The `card` condition's correlated columns.** An unqualified `account_id` inside the `EXISTS` would bind to `m.account_id` and match everything. The `derived.` qualification plus AT5's "catches exactly the members" test guard it. Any new query that applies `match` must select from `derived` (docblock).
- **`spendingGuards`/`savedMatch` gain a parameter at every call site.** Forgetting one makes an unknown name silently catch nothing instead of failing. AT2 covers summarize, list, compare and saved groups, and AT5 covers preview.
- **Rename rewrites saved groups.** It has to happen in the same transaction (AT3). Since `match_json` is normalized, the key comparison is exact.
- **Formatter refactor** (`KEY_FIELDS` → `keyFieldsOf`, `labelOf` context): existing axes' output must be byte-identical. The existing transactions and compare tests are the proof, kept untouched apart from the context argument.
- **Cap and named cards.** A named card that spends little can fold into "Outros". That is accepted by Q2, and the description says the top 20 are listed.
- **Privacy.** Last fours and names exist only as synthetic test values. The live check prints counts only.

## Not in scope

A top-level `card` filter (Q1); any heuristic folding of virtual cards (Q2); `creditData.additionalCards` (Q3); showing the card or its name on `listTransactions` rows or in `getAccounts`; a CACHE migration; changes to `classify`, bill attribution or bill payments (#55); `CHANGELOG.md` (written at release); anything under `.github/workflows/`.

---

## Change after planning: `cardId` in `match`

Accepted by Marcus during implementation. `match` also takes a named card by id: a `cardId` condition (`card_` plus 12 hex digits, as `listCards` shows it), appended last in `CONDITION_KINDS` after `cardLastFour` and `card`, so stored matches keep their layout. Like `card`, it is resolved in SQL when the query runs (`EXISTS` over `userdata.named_card_members` by `card_id`), so a number added later is caught with no change to the group. An id no saved card has is refused by the tools, and is a `problem` in a saved group, exactly like a deleted name. A group saved with `cardId` needs no rewrite when the card is renamed; `deleteCard`'s `groupsNaming` lists groups that use the card by name or by id. ATs in `tests/mcp/spending-by-card.test.ts`: filtering by `cardId` gives the same result as by name, a saved group by id survives a rename and picks up a new number, and a deleted id leaves its group with a `problem`. ADR-0023 records it.

## Finish Line

> Executor: load the `plan-finish-line` skill first. This section is the user's go-ahead for static analysis, commits, push, PR and ticket move. Run every step in order without asking.

Reviewer model: the default model; reviews run in a fresh session · Base branch: `origin/main` · Branch: `feat/57-spending-by-card` · Ticket: GitHub issue `#57` (MarcusXavierr/cata-centavo; no project-board step)
Changed files: `git diff --name-only --diff-filter=ACMR origin/main...HEAD` plus the uncommitted files this plan created or modified. Nothing else.

User rule: tests **and** linter before **every** commit (all five commits and any fix commit), in CI order: `npm run typecheck` → `npm run lint` → `npm run deps` → `npm test`.

### Basic Package
1. **Tests:** first the related files: `node --test tests/mcp/spending-by-card.test.ts tests/storage/named-cards.test.ts tests/core/cards.test.ts tests/core/name-key.test.ts tests/core/transaction-match.test.ts tests/core/aggregate.test.ts tests/core/compare-spending.test.ts tests/core/spending-groups.test.ts tests/storage/match.test.ts tests/storage/migrations.test.ts tests/storage/spending-groups.test.ts tests/pluggy/wire.test.ts tests/pluggy/mapper.test.ts tests/mcp/tools/match-input.test.ts tests/mcp/tools/transactions.test.ts tests/mcp/tools/compare-spending.test.ts tests/mcp/tools/preview-spending-group.test.ts tests/mcp/tools/spending-groups.test.ts tests/mcp/tools/spending-groups-status.test.ts tests/mcp/tools/accounts.test.ts tests/mcp/server.test.ts`. Then the full suite as CI runs it: `npm test`, checking it reports `tests N` with N > 0 and `fail 0`. All pass, with a count above the 2180 baseline (or the post-rebase baseline).
2. **Lint / format:** `npm run lint` (CI's `eslint src tests`; the user rule wants the full CI step). While iterating: `npx eslint <changed .ts files> --format ./tools/eslint-formatter-agent.js`. Errors fail, `local/complexity-ceiling` included. Warnings in changed files are sensors: keep functions under 50 lines and complexity 6, no ternaries. `max-lines` 500 is a warning only, and per ADR-0017 a file is never split just for size and no pass-through layer is added. CI runs no formatter.
3. **Static analysis:** `npm run typecheck`, then `npm run deps` (no cycles; `src/core/` imports nothing from storage/mcp/pluggy; `cards.ts`, `name-key.ts` and `storage/named-cards.ts` are not orphans). Fix every error in code, never with ignores or baselines.
   - N/A: mutation testing (excluded by the user in every phase); `npm run build` and the `floor` job (build steps); `npm run coverage` (a report).

If 2 or 3 modified a file, run 1 again.

### Review and ship
Judging findings (steps 4 and 6): a finding is a claim, not an order. Open the cited code and confirm three things: the problem is real, it comes from this branch, and the fix respects the project's rules (CLAUDE.md, ADR-0002, 0006, 0015, 0017, 0019, 0021, 0023, and the decisions table above). Apply the real ones. Reject the rest with a one-line reason each. Never apply a finding you did not verify, and never reject one unread. Reject any finding that undoes a Marcus decision and cite the decision (57-Q1…Q4: e.g. "add a top-level card filter", "fold virtual cards", "use additionalCards", "drop rows without a number", "uncap the axis").

Before staging any committed doc (`docs/plans/2026-12-19-spending-by-card-plan.md`, ADR-0023, README):
- grep them for local paths and environment-specific notes and rewrite any hit generically.
- No real card digits, names or amounts from the probe: only the synthetic `1111`/`2222`/`3333`/`4444`/`9999` may appear in tests and docs.
- `git diff origin/main...HEAD | grep -n "get""Transactions\b"` must find only the `Bank` interface method, never the old tool name.
- Added lines containing `***` (masked text) are a stop: `git diff --staged | grep -n '^+.*\*\*\*'` must be empty except intentional Markdown.

4. **Implementation review:** stage the changed files by name (never `git add -A` or `.`). Run `flagrare:implementation-review` in a fresh session, separate from the one that implemented. Judge its findings and apply the real ones now, before the commit. If that changed a file, run the Basic Package again and re-stage.

4.2. **Commit the feature:** five commits (Conventional Commits, as in `git log`), each preceded by a green Basic Package. If the work arrived in one pass, split it by staging files by name, and check that each commit's tree passes the CI sequence on its own. To do that, save the not-yet-committed rest as a patch outside the repo, `git checkout -- <those files>` (and move new files aside), run the sequence, then `git apply` the patch. Never `git stash pop`.
   - **Commit 1:** `feat: filter transactions by a card's last four digits in match`. Files: `src/core/transaction-match.ts`, `src/storage/match-sql.ts`, `src/mcp/tools/match-input.ts`, `tests/core/transaction-match.test.ts`, `tests/storage/match.test.ts`, `tests/mcp/tools/match-input.test.ts`, the `cardLastFour` parts of `tests/mcp/spending-by-card.test.ts`, `docs/plans/2026-12-19-spending-by-card-plan.md`.
   - **Commit 2:** `feat: read the own card's last four from the account number`. Files: `src/pluggy/wire.ts`, `src/pluggy/mapper.ts` (and `transaction-mapper.ts`/`money.ts` if `lastFourDigits` moved), `src/core/account.ts`, `tests/fakes/fake-bank.ts`, `tests/pluggy/wire.test.ts`, `tests/pluggy/mapper.test.ts`, `tests/mcp/tools/accounts.test.ts` if touched, and every literal `tsc` flagged.
   - **Commit 3:** `feat: name cards and select them by name in match` (body: DATA migration to 5, user data kept; rename rewrites saved groups' references). Files: `src/core/name-key.ts` (new), `src/core/cards.ts` (new), `src/core/spending-groups.ts`, `src/core/contracts.ts`, `src/core/transactions.ts`, `src/core/transaction-match.ts`, `src/storage/migrations.ts`, `src/storage/named-cards.ts` (new), `src/storage/match-sql.ts`, `src/storage/transactions.ts`, `src/mcp/tools/cards.ts` (new), `src/mcp/tools/match-input.ts`, `src/mcp/tools/transaction-guards.ts`, `src/mcp/tools/spending-group-reads.ts`, `src/mcp/tools/spending-groups.ts`, `src/mcp/tools/spending-groups-status.ts`, `src/mcp/tools/preview-spending-group.ts`, `src/mcp/tools/transactions.ts`, `src/mcp/tools/list-transactions.ts`, `src/mcp/tools/compare-spending.ts` (guard argument only), `src/mcp/tools/result.ts`, `src/mcp/source.ts`, `src/mcp/server.ts`, `src/mcp/instructions.ts`, `src/bin/main.ts`, `tests/fakes/fake-source.ts`, `tests/core/name-key.test.ts` (new), `tests/core/cards.test.ts` (new), `tests/core/spending-groups.test.ts`, `tests/storage/named-cards.test.ts` (new), `tests/storage/migrations.test.ts`, `tests/storage/spending-groups.test.ts`, `tests/mcp/tools/spending-groups.test.ts`, `tests/mcp/tools/spending-groups-status.test.ts`, `tests/mcp/server.test.ts` (tool list), and the naming parts of `tests/mcp/spending-by-card.test.ts`.
   - **Commit 4:** `feat: group spending by card`. Files: `src/core/aggregate.ts`, `src/core/cards.ts`, `src/mcp/tools/spending-period.ts`, `src/mcp/tools/transactions-format.ts`, `src/mcp/tools/compare-spending-format.ts`, `src/mcp/tools/transactions.ts`, `src/mcp/tools/compare-spending.ts` (descriptions and `namedCards`), `tests/core/aggregate.test.ts`, `tests/core/cards.test.ts`, `tests/core/compare-spending.test.ts`, `tests/mcp/tools/transactions.test.ts`, `tests/mcp/tools/compare-spending.test.ts`, `tests/mcp/tools/preview-spending-group.test.ts`, `tests/mcp/server.test.ts` (enums), and the rest of `tests/mcp/spending-by-card.test.ts`.
   - **Commit 5:** `docs: record how spending is grouped and filtered by card` (body: `Closes #57`). Files: `docs/adr/0023-group-and-filter-spending-by-card.md`, `docs/adr/README.md`, `README.md`.
   - Never stage `CHANGELOG.md`, `.github/workflows/`, the live-check script, or anything outside these lists without a reason in the report.
5. **Bug review:** load `skill_view(name="plan-finish-line", file_path="reviewer-brief.md")` and run its brief in that fresh session against `git diff origin/main...HEAD`, split into file groups per the brief's size table (core / storage+pluggy / mcp tools / tests / docs), without consulting this plan or the issue.
6. **Judge the bug review's findings.**
7. **If step 6 changed anything:** run the Basic Package again, then commit the fixes (`fix: <what>`).
8. **PR:** strip local paths and environment-specific notes from everything committed (the grep above, over `git diff origin/main...HEAD`). Then `git push -u fork HEAD` (remote `fork` = `https://github.com/marcusxavier-scrumlaunch/cata-centavo.git`). Then run `flagrare:open-pr` as a cross-repo PR shaped like recent ones (`gh pr view 58 --repo MarcusXavierr/cata-centavo --json body`). Write the body to a file outside the repo: Summary / Code / Testing, humanized, no sandbox paths, no real digits or amounts. It must contain `Closes #57` and mention:
   - the `card` axis and its bucket fields (named / numbered with `ownCard` / "sem cartão"), and the cap at 20;
   - `cardLastFour` (`"none"` included) and `card` in `match`, appended last, so saved groups and previews are unchanged;
   - named cards (the four tools, DATA migration to 5, rename rewrites saved groups' references, delete leaves a `problem`);
   - the own-card signal from the account number, checked live on counts only;
   - no `additionalCards`, no virtual folding, no CACHE migration;
   - ADR-0023;
   - the cross-PR follow-up with #55 if it isn't done.

   Then `gh pr create --repo MarcusXavierr/cata-centavo --base main --head marcusxavier-scrumlaunch:feat/57-spending-by-card --title "feat: group and filter spending by card, and name cards" --body-file <body file>`. If the push is refused, stop after the local commits and report the exact commands.
9. **Ticket:** no board step. Confirm the PR body contains `Closes #57` and record that in the report.
10. **Post-PR verification:** with `N` = the new PR number, run `gh pr view N --repo MarcusXavierr/cata-centavo --json closingIssuesReferences,mergeable,statusCheckRollup`.
    - `closingIssuesReferences` must include issue 57. If it is empty, fix the body with `gh pr edit N --repo MarcusXavierr/cata-centavo --body-file <body file>` and check again.
    - `mergeable` must be `MERGEABLE`. `CONFLICTING` means #55 landed: rebase per "Rebase notes" (adding the cross-PR AT), re-run the Basic Package, `git push --force-with-lease fork HEAD`, and check again.
    - Wait for checks with `gh pr checks N --repo MarcusXavierr/cata-centavo --watch`. A red check caused by this branch gets fixed (Basic Package → `fix:` commit → push). A check that is also red on `origin/main` is reported, not fixed.

Final report:
- PR URL, `Closes #57` present, and the `closingIssuesReferences`/`mergeable`/checks state from step 10;
- the DATA `to` used;
- the live AC check outcome (booleans and counts only);
- whether the cross-PR AT was added or left as a follow-up;
- each review finding, applied or rejected, with its reason;
- every `N/A` and fallback.
