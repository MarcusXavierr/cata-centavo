# [BE] Add a listInvestmentTransactions tool for contributions, redemptions and tax withheld

**Type:** Story
**Priority:** Medium
**Tracker:** GitHub
**Ticket:** [#29](https://github.com/MarcusXavierr/cata-centavo/issues/29)
**Status:** created
**Size:** 2 days

## Goal

Let an agent answer "how much did I put into CDBs this year?" and "how much income tax was withheld on my redemptions?" from `GET /investments/{id}/transactions`.

## Context

`getInvestments` says what each position is worth now and, by design, nothing about how it got there. Pluggy does return the movements, but the [new-endpoints probe](../research/2026-12-13-new-endpoints-probe.md) found them only on CDBs and funds: every stock and treasury position came back with an empty list. A tool that sums what arrives without saying what is missing would report "R$ 0 invested in stocks", which is a precise-looking wrong answer of the kind the README promises to avoid.

## Where to look

`src/core/investments.ts` already walks positions per connection; `src/mcp/investment-cursor.ts` is the paging pattern to follow if the list grows.

## What needs to happen

Fetch movements per position and expose them with type (buy, sell, interest, amortization, tax, transfer), date, gross and net amount, and the non-null fees (`incomeTax`, `iof` are the only ones seen populated). Return totals per type for the requested range, and list positions that reported no movements at all so the agent can say the history is unavailable for them rather than empty.

## Acceptance criteria

* A CDB redemption shows gross amount, net amount and the income tax withheld.
* Totals per type over a range equal the sum of the listed movements.
* A stock position with no reported movements is named in the response as "no history from the bank", not counted as zero.
