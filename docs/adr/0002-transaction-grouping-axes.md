---
status: accepted
date: 2026-12-13
decision-makers: Marcus Xavier
---

# Group transactions by month, merchant, counterparty or account, with spent and received in every group

## Context and Problem Statement

`summarizeTransactions` grouped by top-level category only. ADR-0001 §14.2 and `docs/prd.md` open decision 4 closed that question on 2026-07-26: category, with up to ten sample ids per group. Questions like "how much did I spend at iFood this year?" or "how did groceries move month by month?" then force the model to page raw rows through `listTransactions` and add them up itself, which is exactly where totals go wrong. The server already sums in integer cents and already knows which rows are not spending.

A group's `total` was the signed sum of every row in it: income, transfers between the user's own accounts, card bill payments and future instalments included. Summing the groups therefore never gave the top-level `spent`, so "the months add up to what I spent" could not be answered from the response as it stood.

Issue #26 asks for more axes, and for the groups to add up. This record supersedes the category-only grouping decided in ADR-0001 §14.2 and in prd.md open decision 4. ADR-0001 itself is left as written.

## Decision Drivers

* Money is summed once, on the server, in integer cents. The model never adds up rows.
* One rule decides what counts as spending. Self-transfers and bill payments must not be spending under any grouping.
* Clients reading today's default response must not break.
* The response has to fit a token budget even for a wallet with 900 merchants in a year.
* `compareSpending` (#27) will reuse the same vocabulary and the same per-group figures.

## Considered Options

* Per-group money: add `spent` and `received` to every group under every grouping, the default included
* Per-group money: add `spent` and `received` only when `groupBy` is not `category`
* Per-group money: redefine `total` as spending for the new axes
* Excluded rows: keep self-transfers and bill payments in their key's group, out of `spent`/`received`
* Excluded rows: drop them from groups and report them in a separate `excluded` field
* Cap: fixed top 20 for `merchant` and `counterparty` only, ranked by `spent`, rest folded into one "Outros" group
* Cap: an optional `maxGroups` parameter applied to every grouping
* Cap: a uniform cap of 20 on every grouping
* Location: generalize `src/core/aggregate.ts` with a per-axis key table
* Location: a new `src/core/grouping.ts` module
* Location: SQL `GROUP BY` in `src/storage/transactions.ts`

## Decision Outcome

Chosen options:

* Every group under every grouping, `category` included, reports `spent` and `received` next to the unchanged `total`, `count` and `sampleIds`. The order of the default `category` groups is unchanged (absolute `total`, largest first). The response echoes `groupBy`, `"category"` when the caller omitted it.
* `groupBy` accepts `category` (default), `month`, `merchant`, `counterparty` and `account`. Month keys on `local_date`, the São Paulo day, as `YYYY-MM`. Merchant keys on `description_norm`. Counterparty keys on `document`, labelled with the most recent `counterparty_name` (the document itself when no row has one). Rows without a document share one `"Sem contraparte"` group. Account keys on the account id, labelled `"<institution> · <name>"`. Each group names its key after the axis: `category`, `month`, `merchant`, `counterparty` or `accountId`, plus `label`.
* Self-transfers and card bill payments stay in their key's group and count in `total` and `count`, but never in `spent` or `received`. Future-dated rows follow the same rule they already followed at the top level. One `classify(row, today)` function decides this for both the groups and the top-level totals.
* `merchant` and `counterparty` stop at the 20 largest groups by `spent`, ties broken by key. The rest fold into one last group, `{others: true, label: "Outros", groupCount, ...}`, whose money and count are the sums of what it folded and whose `sampleIds` are the ten largest rows across all of it. Months come in calendar order, and accounts by `spent`. Neither is capped.
* The logic lives in `src/core/aggregate.ts`: an exported `GROUP_BY` const object with its derived `GroupBy` union, a table with one entry per axis (key, optional name, ordering, capped or not), and an exported pure `capGroups`.

Every group adding up to the top-level figures is the acceptance criterion, and only a figure computed with the top-level rule can give that. Adding fields keeps one response shape and breaks no client. Keeping excluded rows in their groups keeps a single algorithm in which only the key changes. Of the three cap options, only the fixed one bounds the two axes that actually explode without truncating a two-year monthly evolution.

### Consequences

* Good, because summing any grouping's `spent` gives the top-level `spent`, under every axis, by construction.
* Good, because the self-transfer and upcoming rules exist once, so a group and the total cannot disagree about what spending is.
* Good, because the existing default fields, values and order stay identical. A regression test with literals captured before the change holds that in place.
* Good, because #27 can import `GROUP_BY`, `aggregate` and `capGroups` instead of re-deriving them.
* Bad, because the default response is no longer byte-identical: every group carries two more fields, and the top level carries `groupBy`. That costs tokens on every call, including callers that never asked for them.
* Bad, because a month's `total` includes transfers between the user's own accounts and bill payments, so someone who reads `total` instead of `spent` sees a number that is not spending.
* Bad, because N = 20 was chosen without measurement, and an agent cannot ask for the top 5 or the top 50.
* Bad, because the `"Sem contraparte"` group holds every card purchase and can be the largest counterparty group. It only drops into "Outros" when twenty documents outspend it.
* Bad, because the group shape now varies by axis (`category`, `month`, `merchant`, `counterparty`, `accountId`, or `others`), so a client that parses groups generically has more cases to handle.
* Neutral, because months with no rows produce no group. Nothing asks for zero-filling, and the model can see the gap.

### Confirmation

Acceptance tests in `tests/mcp/tools/transactions.test.ts` (AT3 to AT5) assert that every axis adds up, that self-transfers and bill payments stay out of spending, that the default response keeps its captured literals, and that the cap returns 20 + "Outros". `tests/core/aggregate.test.ts` covers each axis key, the counterparty name rule and the cap. `local/complexity-ceiling` keeps per-axis branching in the lookup table.

## Pros and Cons of the Options

### Add `spent` and `received` to every group under every grouping

* Good, because there is one group shape, and the sums close by construction under every grouping.
* Good, because #27 reuses the figures directly.
* Bad, because "without `groupBy` the response is unchanged" is read liberally: fields are added, none are changed.

### Add `spent` and `received` only when `groupBy` is not `category`

* Good, because the default response stays literally identical, byte for byte.
* Bad, because one tool returns two group shapes, the formatter has to branch on the axis, and #27 has to handle both.

### Redefine `total` as spending for the new axes

* Good, because no new field is needed and the payload stays small.
* Bad, because the same name means two things depending on `groupBy`, which is the "two totals for one question" ambiguity the PRD's first rule forbids.

### Keep excluded rows in their key's group, out of `spent`/`received`

* Good, because it is exactly today's category behaviour, and the key is the only thing that changes between axes.
* Bad, because `total` for a month includes internal transfers, which can confuse a reader who looks only at `total`.

### Drop excluded rows from groups into a separate `excluded` field

* Good, because groups are clean, and `total` equals `received − spent` in each group.
* Bad, because category and the other axes would behave differently, a new field appears, and the aggregate needs more conditional logic.

### Fixed top 20 for merchant and counterparty only

* Good, because month, account and category are naturally small (about 24 months, a few accounts, 22 categories), so no parameter is needed and the token budget is predictable.
* Bad, because the agent cannot change N.

### Optional `maxGroups` parameter on every grouping

* Good, because the agent controls its own token budget.
* Bad, because it is another parameter that needs a "reaches the request" test, it touches the default category response, and nobody has asked for it yet.

### Uniform cap of 20 on every grouping

* Good, because a single rule is easy to explain.
* Bad, because a two-year monthly evolution has 24 groups and would be truncated, which is wrong for exactly the question month grouping exists to answer.

### Generalize `src/core/aggregate.ts`

* Good, because the issue locates the change there ("the grouping key is the one thing that changes"), the self-transfer rule stays in one place, and it is testable without I/O.
* Bad, because `aggregate.ts` grows from about 120 lines to about 260, and `CategoryGroup` becomes a generic group type that every consumer has to follow.

### A new `src/core/grouping.ts` module

* Good, because the files stay smaller and more focused.
* Bad, because logic that always changes together ends up split across two files.

### SQL `GROUP BY`

* Good, because fewer rows travel from SQLite into JavaScript.
* Bad, because `isSelfTransfer` and the upcoming split would be duplicated in SQL (two totals for one question), and sample ids and the cap get awkward. A wallet's few thousand rows do not justify it.

## More Information

Issue #26. Implementation plan: `docs/plans/2026-12-13-search-and-grouping-plan.md`. Search is recorded separately in ADR-0003. Supersedes the category-only grouping of ADR-0001 §14.2 and prd.md open decision 4.
