# [BE] Add a compareSpending tool that explains what changed between two periods

**Type:** Story
**Priority:** Medium
**Tracker:** GitHub
**Ticket:** [#27](https://github.com/MarcusXavierr/cata-centavo/issues/27)
**Status:** created
**Size:** 1–2 days
**Depends on:** [#26](https://github.com/MarcusXavierr/cata-centavo/issues/26) (grouping)

## Goal

Answer "why did I spend more in November than in October?" with the differences already computed, per category or merchant.

## Context

The agent can call `getTransactions` twice and diff the results, but that puts the subtraction and the matching of groups back in the model's head, and groups present in only one period are easy to drop. A dedicated tool returns the deltas directly and names what appeared or disappeared.

## What needs to happen

New tool taking two date ranges and the same `groupBy` axis. It reuses the grouped aggregation for both ranges and returns, per group, both totals, the absolute and relative change, sorted by absolute change. Groups present in one period only are reported as new or gone, not as a 100% change.

## Acceptance criteria

* The overall difference equals `spentCents(B) − spentCents(A)` from two `getTransactions` calls.
* A merchant seen only in period B appears as new, with its total.
* Ranges of different lengths are accepted and the response says how many days each covers.
