# [BE] Add setBudget, listBudgets, deleteBudget and getBudgetStatus tools for monthly spending limits

**Type:** Story
**Priority:** Medium
**Tracker:** GitHub
**Ticket:** [#45](https://github.com/MarcusXavierr/cata-centavo/issues/45)
**Status:** created
**Size:** 2–3 days
**Depends on:** [#44](https://github.com/MarcusXavierr/cata-centavo/issues/44) (limits on a subcategory) and [#26](https://github.com/MarcusXavierr/cata-centavo/issues/26) (limits on a search)

## Goal

Let the user set monthly limits like "R$ 300 on delivery" or "R$ 500 on Uber and 99", and ask "how am I doing on my budgets?" with the sums and the pace already computed.

## Context

The server answers what was spent but not whether that is too much, because it has nowhere to store a target. The first consumer is a daily check in the user's assistant that warns as a limit approaches, so the status has to be cheap, deterministic and honest about stale data: a card charge can take days to arrive, and a connection can report `UPDATED` while being months behind. Budgets are user data like closing days and category corrections, so they belong in `data.db`, which survives cache rebuilds. Sending the warning stays outside the server, which only answers over stdio.

## Where to look

`setClosingDay` / `listClosingDays` / `deleteClosingDay` (`src/storage/closing-days.ts`, `src/mcp/tools/closing-days.ts`) are the shape to copy, including the entry in `DATA_MIGRATIONS`. Spent-so-far should come from the same aggregation as `getTransactions`, so self-transfers, card bill payments, refunds and manual corrections are handled once.

## What needs to happen

A budget has a name, a monthly limit, and a scope: any category id in the tree (a group or a subcategory), or a text search over description and counterparty, for spending the categories don't isolate. `getBudgetStatus` returns, for a month (default current), each budget's limit, spent so far, remaining, percentage used, and a linear pace ("at this rate, R$ X by the end of the month"). Each budget also states the date its data runs through (the `dataThrough` the spending tools already report) and, for a subcategory scope, the lower-bound note from [#44](https://github.com/MarcusXavierr/cata-centavo/issues/44).

## Acceptance criteria

* A budget set once applies to every month until deleted, and survives a cache rebuild.
* Spent-so-far equals `getTransactions` for the same scope and month.
* A budget on `11020000` (Food delivery) excludes restaurants; a budget on the search `uber|99` matches both apps regardless of category.
* The pace is labelled as linear, and a budget whose connections are stale says so instead of reporting a quiet month.
