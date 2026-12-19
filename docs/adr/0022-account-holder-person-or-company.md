---
status: proposed
date: 2026-12-19
decision-makers: Marcus Xavier
---

# Tell a personal (PF) connection from a company (PJ) one by the identity's tax number, read on demand and never stored (refines 0008)

## Context and Problem Statement

A user with both Nubank and Nubank Empresas linked through MeuPluggy asked how much they had spent by PIX and got one total for both. Nothing the server returns tells the two apart: both connections report `institution: "MeuPluggy"`, both checking accounts are named "Nu Pagamentos S.A. - Instituição de Pagamento (Conta Pré-paga)", and both identities carry the user's CPF in `document`, because a company connection names the person who represents it there. An agent can only split the answer after working out by hand which account is the company's.

A probe against the real connections found where Pluggy does say it. On the company connection, `GET /identity` carries the CNPJ in `taxNumber`, the same CNPJ that appears as counterparty on the PIX rows between the two accounts. On the personal connection `taxNumber` is absent. `GET /accounts` agrees on the checking accounts (`taxNumber` is the CNPJ on one, the CPF on the other) but leaves it empty on both credit cards.

## Decision Drivers

* An agent must be able to answer "PF or PJ?" from `getAccounts` alone, cards included.
* ADR-0008's privacy guarantee holds: nothing from identity beyond what a rule needs reaches the core, and only the owner's CPF is ever written to disk.
* No change to what counts as spending, income or a self-transfer. ADR-0008 rejects a CNPJ owner on purpose, so a PIX from the user's company to their personal account still counts as income on the personal side.

## Considered Options

* `holder` per connection from the identity's `taxNumber`, fetched when accounts are listed
* `holder` per account from the account's own `taxNumber`
* A `holder` filter and `groupBy` across the transaction tools as well

## Decision Outcome

Chosen option: "`holder` per connection from the identity's `taxNumber`", because a holder belongs to the login, not to one account, and the identity is the one place that names it for cards too.

* The identity adapter reads `taxNumber` next to `document` and `documentType`, as digits.
* `core/holder.ts` maps an identity to `person` or `company`: a 14-digit number in either field is a company, otherwise an 11-digit one is a person, otherwise `null`.
* `getAccounts` and `getBalanceByAccount` ask the identity of each connection alongside the accounts and add `holder` to every account. A failed identity request only warns, and the account is listed without `holder`.
* Nothing new is stored. The CNPJ lives in memory for the length of one call.
* The server instructions tell the agent to answer per holder when both are connected, filtering with `match` on `accountId`.

### Consequences

* Good, because an agent can split any answer by PF and PJ with tools it already has: `getAccounts` to learn the holder, `match` on `accountId` to filter, or a spending group to keep the split.
* Good, because the derivation, the totals and ADR-0008's self-transfer rule are untouched.
* Bad, because `getAccounts` makes one more request per connection.
* Bad, because filtering by holder still takes account ids. A `holder` filter on the transaction tools stays a possible follow-up.
* Neutral, because a connection whose bank publishes no identity gets no `holder`, the same as today.

### Confirmation

* `tests/core/holder.test.ts` covers the mapping table and the identity failure.
* `tests/mcp/tools/accounts.test.ts` covers a company connection, a personal one, a card inheriting its connection's holder, and an unavailable identity.
* `tests/pluggy/wire.test.ts` and `tests/pluggy/client.test.ts` cover `taxNumber` reaching the core as digits, with every other identity field still dropped.

## Pros and Cons of the Options

### `holder` per account from the account's `taxNumber`

* Good, because `/accounts` is already fetched, so no extra request.
* Bad, because cards come back without it and would have to borrow it from a sibling account, which `getBalanceByAccount` does not have.

### A `holder` filter and `groupBy` on the transaction tools

* Good, because "how much did the company spend" would be one call with no account ids.
* Bad, because it needs the holder in the cache and a new filter, axis and match condition, for a question `match` on `accountId` already answers. Left for when the account-id route proves too clumsy.
