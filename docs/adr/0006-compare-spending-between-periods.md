---
status: accepted
date: 2026-12-14
decision-makers: Marcus Xavier
---

# Compare spending between two periods by joining uncapped groups on spent only (refines ADR-0002)

## Context and Problem Statement

Issue #27 asks for a `compareSpending` tool that answers "why did I spend more in November than in October?". Today that takes two `summarizeTransactions` calls, then subtraction and group matching done in the model's head, and groups that exist in only one period get lost along the way. The issue's acceptance criteria: the overall difference equals `spent(B) − spent(A)` from two `summarizeTransactions` calls; a merchant seen only in period B appears as new, with its total; ranges of different lengths are accepted and the response says how many days each covers.

The obvious build, calling `aggregate()` twice and diffing the results, gives wrong answers. `aggregate()` caps merchants and counterparties at 20 and folds the rest into "Outros". A merchant that sat inside October's "Outros" and became November's largest would show up as new, because its October half is no longer a group of its own.

This refines ADR-0002 (grouping axes, `classify`, the cap) and edits nothing in it.

## Decision Drivers

* The overall change has to match two `summarizeTransactions` calls exactly, so both tools must classify rows with the same rule.
* New and gone must mean what a user means by them: no spending in one of the two periods.
* The answer has to fit a model's context: hundreds of merchants cannot all be listed.
* All arithmetic stays in integer cents on the server. The model never subtracts, matches or scales anything.
* A period of 15 days and a period of 31 days must be comparable without inventing amounts that appear on no statement.

## Considered Options

* Compare spent only, joining both periods' uncapped groups, then cap
* Compare spent and received
* Compare the signed group total
* Cap each period before joining (call `aggregate()` twice)
* Never cap
* Scale group changes to equal day counts
* Flat inputs (`startDateA`, `endDateA`, `startDateB`, `endDateB`)

## Decision Outcome

Chosen option: "Compare spent only, joining both periods' uncapped groups, then cap", because it is the only option that meets all three acceptance criteria without false new or gone groups and still fits the token budget.

The rules, implemented in `src/core/compare-spending.ts` over `groupRows` in `src/core/aggregate.ts`:

* Money compared. Spent only, using ADR-0002's `classify`: transfers between the user's own accounts, card bill payments, income and future-dated rows are never spending. Future rows are reported per period as `upcoming`.
* Status. `new` when the base period A spent nothing and B spent something, `gone` for the reverse, `changed` otherwise (an equal non-zero spend included). A group with no spending in either period is omitted.
* Join. Both periods are grouped with `groupRows`, which is `aggregate()` without the cap, and joined by key. The null key (Uncategorized, Sem contraparte) joins like any other.
* Order and cap. Sorted by the absolute change, largest first in either direction, ties by key with the null key first. Merchants and counterparties keep the top 20 and fold the rest into one last "Outros" with both periods' spending, the change and `groupCount`. Categories, months and accounts are never folded, as in ADR-0002. The limit comes from `groupLimit`, shared with `summarizeTransactions`.
* Days. Each period reports `days`, both ends included, and `spentPerDay`, rounded half up to whole cents in integer arithmetic. Group changes are real amounts and are never scaled.
* Percent. `changePercent` is the change relative to A, in tenths of a percent, rounded half away from zero in integer arithmetic. It is omitted for new and gone groups, and for "Outros" or the overall change when A spent nothing.
* Filters. Each period is a `{startDate, endDate}` object. `categories`, `search`, `accountType`, `accountSubtype`, `minAmountCents` and `maxAmountCents` apply to both periods, through the same `toTransactionFilter` that builds `summarizeTransactions`' request. Periods may overlap and need not be in order: A is the base and B the comparison.

### Consequences

* Good, because one call answers "why", and the groups' `spentA`, `spentB` and `change` add up to the top-level figures.
* Good, because a period's `spent` is the same number `summarizeTransactions` reports for it, by construction rather than by test.
* Good, because a merchant that was small in one period and large in the other is matched across both before anything is folded.
* Bad, because changes in income are invisible, and a group that only received money disappears from the answer.
* Bad, because a merchant whose description changed between the periods shows up as one gone and one new group until merchant names are normalized (#23).
* Bad, because a gone group has no percent even though −100% is computable; the status says it instead.
* Bad, because ordering by absolute change puts a month list out of calendar order.
* Neutral, because overlapping periods are allowed, so a row in both ranges counts in both.

### Confirmation

* `tests/mcp/server.test.ts` calls `compareSpending` and `summarizeTransactions` through the assembled server against the in-memory SQLite store and checks that the change is the difference of the two `spent` figures, that a B-only merchant is `new` with its total and that each period reports its days.
* `tests/mcp/tools/compare-spending.test.ts` proves each shared filter reaches both period queries exactly as `summarizeTransactions` would send it, the spent-only rule, the cap after the join and every refusal.
* `tests/core/compare-spending.test.ts` holds the status matrix and the percent and per-day rounding as table tests. Mutation testing covers the module.

## Pros and Cons of the Options

### Compare spent only, joining both periods' uncapped groups, then cap

* Good, because it meets the three acceptance criteria and reuses ADR-0002's classification unchanged.
* Good, because the payload stays bounded for merchants and counterparties.
* Bad, because income is out of scope.

### Compare spent and received

* Good, because it would also explain a drop in income.
* Bad, because it doubles the payload and leaves no single ranking to sort by.
* Bad, because a group with only own-account transfers or only income would show up as new or gone with zero spending.

### Compare the signed group total

* Good, because it is one field per group.
* Bad, because the total includes own-account transfers and card bill payments, which ADR-0002 says are not spending, so it would break the first acceptance criterion.

### Cap each period before joining (call `aggregate()` twice)

* Good, because it needs no change to the core.
* Bad, because a merchant inside one period's "Outros" shows up as new or gone, the exact failure the issue asks to prevent.

### Never cap

* Good, because nothing is hidden.
* Bad, because a year of card spending has hundreds of merchants, which blows the token budget for the answer.

### Scale group changes to equal day counts

* Good, because a 15-day period against a 31-day one would line up at first glance.
* Bad, because the scaled amounts exist on no statement, and the answer would carry two totals for one question.

### Flat inputs (`startDateA`, `endDateA`, `startDateB`, `endDateB`)

* Good, because the schema stays one level deep.
* Bad, because it reads worse and needs the range check written twice, where two period objects reuse one checked schema and an error names the period it came from.

## More Information

* Issue #27 and its plan, `docs/plans/2026-12-14-compare-spending-plan.md`.
* ADR-0002, `docs/adr/0002-transaction-grouping-axes.md`: the axes, `classify` and the cap this record builds on.
* Revisit if users ask how income changed, or once #23 normalizes merchant names and a renamed merchant can be matched across periods.
