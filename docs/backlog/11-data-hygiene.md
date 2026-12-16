# [BE] Recognise self-transfers from identity data and flag connections that stopped syncing

**Type:** Story
**Priority:** Medium
**Tracker:** GitHub
**Ticket:** [#31](https://github.com/MarcusXavierr/cata-centavo/issues/31)
**Status:** created
**Size:** 2–3 days

## Goal

Two correctness fixes the probe surfaced: transfers between the user's own accounts inflate totals, and a stale connection looks healthy.

Each part below ships as its own PR and can be checked off independently.

## Parts

- [ ] Recognise transfers between the user's own accounts using the owner's CPF and account numbers
- [ ] Flag connections that stopped syncing in listSources and doctor even when Pluggy reports UPDATED

---

### Recognise transfers between the user's own accounts using the owner's CPF and account numbers

#### Goal

Stop counting a PIX between the user's own accounts as spending when the category doesn't say it was a self-transfer.

#### Context

`isSelfTransfer` in `src/core/self-transfer.ts` decides only from the category, so a PIX to yourself that Pluggy labels as a generic transfer counts as spending in one account and income in the other, inflating both totals. `GET /identity` returns the owner's CPF on every connection and, on four of five, the owner's account numbers ([probe](../research/2026-12-13-new-endpoints-probe.md)). Matching the transaction's counterparty against those is a deterministic rule, not a heuristic.

#### What needs to happen

Fetch identity per connection at harvest and keep only the owner's CPF and account numbers (no names, addresses or emails). Treat a row as a self-transfer when its counterparty document is the owner's CPF, or its payment data points at one of the owner's accounts. A manual category correction still wins.

One gap to close on the way: `paymentDetails` in `src/pluggy/transaction-mapper.ts` reads only `paymentData.receiver`, so on an incoming PIX the counterparty stored is the user, not the sender. Credits need the payer's document instead.

#### Acceptance criteria

* A PIX from one own account to another, categorized as a generic transfer, is excluded from spending and income totals.
* A PIX to a third party with a different CPF is unaffected.
* Nothing from identity other than the CPF and account numbers is written to disk.

---

### Flag connections that stopped syncing in listSources and doctor even when Pluggy reports UPDATED

#### Goal

Warn when a connection's data is weeks old, so an agent doesn't answer "how much did I spend this month?" from a bank that stopped syncing.

#### Context

Pluggy's `status: UPDATED` doesn't mean recent. In the [probe](../research/2026-12-13-new-endpoints-probe.md) one connection reported `UPDATED` with `lastUpdatedAt` more than three months old, and nothing in the response said so. The README already warns about this, but nothing in the tools acts on it: `listSources` returns `lastUpdatedAt` raw and leaves it to the model to notice.

#### Where to look

`describeSync` in `src/cli/sync.ts` already turns `lastUpdatedAt` into "synced 3h ago" for `doctor`; `src/mcp/tools/sources.ts` is the tool side.

#### What needs to happen

Add a `stale` flag (and a one-line reason) when `lastUpdatedAt` is older than a threshold, regardless of status, in both `listSources` and `doctor`. The tool descriptions of the spending tools should tell the agent to mention stale connections when they affect the asked range.

#### Acceptance criteria

* A connection last updated 90 days ago is flagged stale in `listSources` and `doctor` even with status `UPDATED`.
* A connection updated yesterday is not flagged.
* The threshold is a named constant with a test at its boundary.
