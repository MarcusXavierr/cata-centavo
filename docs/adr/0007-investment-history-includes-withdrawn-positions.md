---
status: accepted
date: 2026-12-14
decision-makers: Marcus Xavier
---

# Investment history walks withdrawn positions too (refines ADR 0001 §16.1's liquidated-investment filter for listInvestmentTransactions)

## Context and Problem Statement

ADR 0001 §16.1 hides fully withdrawn investment positions: a position whose `status` is `TOTAL_WITHDRAWAL` and whose `balance` and `amount` are both `0` is something the holder no longer has, so `getInvestments` drops it in the mapper. That rule is right for "what do I hold now?".

Issue #29 asks a different question: "how much did I put into CDBs this year, and how much income tax was withheld on my redemptions?". The answer lives in `GET /investments/{id}/transactions`, one request per position. A shape probe of 2026-12-13 against the author's wallet (counts and kinds only, no values) found that 10 of the 27 CDBs with any history are fully withdrawn, and that fully redeemed CDBs carry a large share of the SELL rows and the income tax withheld on them. Walking only the positions `getInvestments` returns would drop exactly the redemptions the question is about. The same probe found every stock and treasury position empty, including the 2 withdrawn treasury bonds.

Which positions does the history tool walk, and how does it relate to the rule in §16.1?

## Decision Drivers

* Answer the redemption and income-tax question with what the bank reported, not with the part of it that survives a filter built for another question.
* Leave `getInvestments` and its contract alone.
* Keep one failure model per connection: a connection either answers or is listed as unavailable.
* No defensive or presumptive code without evidence (CLAUDE.md).

## Considered Options

* A new `Bank.getInvestmentHistory` over the raw `/investments` list, withdrawn positions included and flagged
* Reuse `getInvestments`, then fetch each returned position's transactions
* Add an `includeWithdrawn` flag to `getInvestments`

## Decision Outcome

Chosen option: "A new `Bank.getInvestmentHistory` over the raw `/investments` list", because it is the only option that sees every redemption without changing a working contract.

The decision includes these rules, which the mapper and the tool enforce:

* "Withdrawn" is the same three-way predicate `getInvestments` hides by (`status === "TOTAL_WITHDRAWAL" && balance === 0 && amount === 0`), shared as one exported function. A `TOTAL_WITHDRAWAL` row with something left in it is not flagged.
* A withdrawn position appears with `withdrawn: true`. When its history is empty, it is listed in `noHistoryFromBank` with that flag.
* The history comes from the dedicated `/investments/{id}/transactions` endpoint. The nested `transactions[]` on a position, which §16.1 says to strip because it is unbounded, stays unused.
* The movement type is the closed union `buy | sell | tax | transfer`, Pluggy's four values. An unknown or null type is a `ResponseShapeError`, and that connection is reported unavailable.
* A total's `net` is reported only when every movement in its group reported one. Otherwise `net` is absent and `netMissing` counts the movements without it.

This record narrows nothing in §16.1 for `getInvestments`. It only says the liquidated-investment filter does not apply to `listInvestmentTransactions`.

### Consequences

* Good, because a fully redeemed CDB's contributions, redemption and income tax are all listed, so "how much IR was withheld this year" adds up to what the bank reported.
* Good, because `getInvestments` keeps its output and its tests untouched.
* Good, because a stock or treasury bond with no history is named as such, rather than turning into a zero in a sum.
* Bad, because withdrawn positions with empty histories add noise to `noHistoryFromBank`.
* Bad, because one odd row, or one failed position request, costs that connection its whole history until a fix ships.
* Bad, because every call costs one request per position on top of the item and the position list, about 65 requests on the author's wallet, against a 360 per minute limiter.
* Bad, because the buy total's `net` usually disappears: contributions often arrive without `netAmount`.
* Neutral, because `getInvestments` and this tool now disagree about which positions exist. That is by design, and the tool description says withdrawn positions are included.

### Confirmation

* `tests/mcp/server.test.ts` calls `listInvestmentTransactions` through the assembled server and the real Pluggy client over a fake network, and pins the withdrawn CDB's redemption in the movements and the withdrawn treasury bond in `noHistoryFromBank` with `withdrawn: true`.
* `tests/mcp/tools/investment-transactions.test.ts` checks that `getInvestments` on the same network still hides both withdrawn positions.
* `tests/pluggy/client.test.ts` checks that `getInvestmentHistory` keeps the withdrawn position that `getInvestments` drops.

## Pros and Cons of the Options

### A new `Bank.getInvestmentHistory`, withdrawn positions included

* Good, because it sees every position the bank reports, so no redemption is lost.
* Good, because the composition (item, positions, one history walk per position) lives in the Pluggy client, and core keeps one call per connection.
* Bad, because it adds a method to `Bank` that every implementer and fake has to follow.

### Reuse `getInvestments`, then fetch each position's transactions

* Good, because it adds no new position walk and reuses a tested path.
* Bad, because it silently loses every fully redeemed CDB's redemptions, the precise-looking wrong answer the issue warns about.
* Bad, because core would have to call the bank once per position, and a failed position would need a failure model of its own.

### An `includeWithdrawn` flag on `getInvestments`

* Good, because one method serves both tools.
* Bad, because it changes a working contract and its mapper for a need only one tool has.
* Bad, because core would still orchestrate N history calls per connection.

### Rejected alternatives for the rules inside the decision

Movement types:

* Map interest and amortization movements too. Good, because the issue names them. Bad, because Pluggy's type set has no such values, so the mapping would be code for data that never arrives.
* Map unknown types to an `other` bucket. Good, because one new Pluggy value does not cost a connection its history. Bad, because it contradicts ADR 0001's "unrecognised = parse failure" rule and would put an unexplained row into totals.

Net totals:

* Sum the nets that are present. Good, because a figure is always there. Bad, because a partial sum next to a full gross reads as the complete net.
* Derive the net as gross minus fees. Good, because the probe found the identity holds on every row that has both. Bad, because the rows without a net are exactly the ones where it cannot be checked, and the project does not publish guesses next to the bank's facts.

## More Information

* Evidence and provider handling: `docs/plans/2026-12-14-investment-transactions-design.md`.
* ADR 0001 §16.1 holds the liquidated-investment rule this record refines for one tool. ADR 0001 is not edited.
* Revisit if Pluggy adds interest or amortization movement types, or if the request cost per call becomes a problem in practice; either change gets its own record.
