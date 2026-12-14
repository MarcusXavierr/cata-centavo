---
status: accepted
date: 2026-12-14
decision-makers: Marcus Xavier
---

# Recognise self-transfers by the owner's CPF as a derivation branch, storing only the CPF in data.db

## Context and Problem Statement

Issue #31 asks that a transfer between the user's own accounts stop counting as spending or income. Today a row is a self-transfer only when its derived category is `04000000` (Same person transfer) or a card bill payment (`core/self-transfer.ts`). That works while Pluggy's enrichment tags the row that way. When it calls an own-account PIX a generic transfer, or sends no category at all, the money leaves one account as `spent` and lands in the other as `received`.

Pluggy's `GET /identity` returns the connection owner's CPF on every connection probed, and every PIX carries the counterparty's CPF or CNPJ. A row whose counterparty is the owner's own CPF is a transfer between their own accounts. The question is where that rule lives in the derivation and where the CPF is kept.

A prerequisite surfaced in the probe: the mapper stored `paymentData.receiver` on every row, and on a credit the receiver is the user. Every cached credit carried the owner's CPF, so any CPF rule would have turned all income into self-transfers. The mapper now picks the counterparty by sign (payer on credits, receiver on debits), and `CACHE_MIGRATIONS` `to: 4` rebuilds existing caches.

This refines ADR-0001 §12.3 (one more branch in the derivation) and §10 (one more table in `data.db`). It supersedes nothing.

## Decision Drivers

* A manual correction must keep winning over anything inferred (ADR-0001 §12).
* The category filter, the grouping and the `spent`/`received` exclusion must agree on what a row is, and the user must be able to see why.
* Nothing from identity beyond what the rule needs may reach disk: the payload holds name, emails, phones, addresses, birth date, relations and bank accounts.
* The rule must survive a cache rebuild and an identity endpoint that is down on that day.
* Derive, don't store: no materialized `category` column.

## Considered Options

* A new `identity` branch in the derivation, after `counterparty` and before `pluggy`, resolving to `04000000`, with the CPF in `data.db`
* A flag on `DerivedTransaction` checked by `isSelfTransfer`
* Recategorize at harvest by writing a counterparty rule for the owner's CPF
* The same branch, with the CPF stored in `cache.db`
* The same branch, also matching the owner's account numbers

## Decision Outcome

Chosen option: "A new `identity` branch in the derivation, with the CPF in `data.db`", because precedence and provenance come from the branch's position in the ordered `BRANCHES` table that both the SQL `COALESCE` and `resolveCategory` walk, so nothing in `isSelfTransfer` or its four callers changes.

* The walk asks `GET /identity` once per connection per load, alongside the transaction walk. Only a `documentType` of `CPF` with exactly 11 digits is accepted; it is written to `userdata.owner_documents` before the rows are replaced, so the same walk's harvest already sees it.
* `c_identity` matches `t.document` against every stored owner CPF, whichever connection reported it: a PIX from bank X to bank Y is a self-transfer from both sides.
* `categorySrc` gains the value `identity`, documented in the `listTransactions` description.
* An identity failure logs a warning and the walk goes on; a CPF stored earlier keeps working.
* The Pluggy adapter's schema names only `document` and `documentType`, so the other identity fields never reach the core.

### Consequences

* Good, because a manual override or a manual counterparty rule still wins, through the existing precedence.
* Good, because the filter, the grouping and the exclusion all read the same derived category, and `categorySrc: "identity"` tells the user why the row moved.
* Good, because the rule keeps working after enrichment disappears: an own-CPF row with no Pluggy category still derives `04000000`.
* Good, because the privacy guarantee is structural: the core cannot leak an identity field it never receives.
* Bad, because `identity` is a new value in a public output field, which an agent or script reading `categorySrc` has to learn.
* Bad, because the owner's CPF sits in `data.db`, a file that is never deleted, including for a connection later removed from `PLUGGY_ITEM_IDS`.
* Bad, because a Pluggy category more specific than "transfer" on an own-CPF row, such as an investment application to an own account, is overridden to Same person transfer. A manual override is the way back.
* Bad, because credits without a payer, about three in four in the probe, lose their document: they drop into "Sem contraparte" in `groupBy: "counterparty"` and are no longer found by searching the user's own CPF. They were filed under the wrong person before.
* Bad, because a transfer to an own account whose counterparty arrives with no CPF is not recognised.
* Neutral, because upgrading rebuilds `cache.db` once, which re-walks every account and is also when identity is first fetched.

### Confirmation

* `tests/mcp/server.test.ts` drives the assembled server: an own-account PIX pair in a generic transfer category leaves `spent`/`received`, a PIX to a third party stays, and identity is asked once per connection.
* `tests/storage/owners.test.ts` covers the precedence (override and manual counterparty win), the identity failure, a CNPJ identity, and a row with no enrichment.
* `tests/storage/owner-privacy.test.ts` runs the real Pluggy client against a full synthetic identity payload and reads both files' bytes: only the CPF is there.
* `tests/core/category-source.test.ts` pins the branch's position.

## Pros and Cons of the Options

### A new `identity` branch, CPF in `data.db`

* Good, because it is one more entry in a table that already drives both the SQL and the resolution.
* Good, because it follows the harvest idea of keeping what arrives while it still arrives.
* Bad, because the CPF is kept in a file that is never dropped.

### A flag on `DerivedTransaction` checked by `isSelfTransfer`

* Good, because it leaves the category untouched, so a more specific Pluggy category stays visible.
* Bad, because the row still shows as Transfers with nothing saying why it was excluded.
* Bad, because the category filter and the exclusion would disagree: filtering by `04000000` would miss rows the totals already treat as self-transfers.

### Recategorize at harvest by writing a counterparty rule

* Good, because it needs no change to the derivation at all.
* Bad, because inference would sit in `counterparty_categories` next to the user's own corrections, in a file that is never dropped.
* Bad, because it is hard to undo: a later manual rule and the inferred one would fight over the same key.

### The same branch, CPF in `cache.db`

* Good, because everything identity-related would be droppable, with no permanent migration.
* Bad, because a rebuild on a day the identity endpoint is down loses the rule until the next successful fetch.

### The same branch, also matching account numbers

* Good, because it could catch own-account transfers whose counterparty arrives without a CPF.
* Bad, because the probe found no extra row it would catch, and the formats agreed on fewer than half of the accounts.
* Bad, because it stores more personal data on disk for no measured gain. It stays a possible follow-up if new evidence appears.
