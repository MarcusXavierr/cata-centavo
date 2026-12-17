---
status: accepted
date: 2026-12-16
decision-makers: Marcus Xavier
---

# Preview a `match` over six full months plus the current one, counted by purchase date by default, through the same read and formatter as `summarizeTransactions` (refines 0006 and 0010)

## Context and Problem Statement

A `match` (ADR-0015) is easy to get subtly wrong: a regex that also catches iFood Mercado, a rule that needs PIX when the user paid by card. Before an agent answers with one, and before #45 saves one as a spending group, it needs to see what the match catches, month by month, and what it almost catches.

#45's groups count card purchases by purchase date, while `summarizeTransactions` counts them by bill by default (ADR-0010). The preview has to show the number the group will report, and its months must never drift from a summary of the same month.

## Decision Drivers

* The agent must test the number the saved group will count, which is by purchase date.
* A preview month must equal `summarizeTransactions` for that month and counting mode, now and after any future change to how a row is classified.
* The near misses must be rows the agent can look at, not only counts.

## Considered Options

Window:

* (a) The 6 full months before the current one, plus the current one marked `partial` (chosen)
* (b) 5 full months plus the current one

Card counting:

* (c) Default `cardsBy: "date"` (chosen)
* (d) Default `cardsBy: "bill"`, like the summary

Near misses:

* (e) `excluded` and `partial` blocks of rows (chosen)
* (f) Near misses grouped by merchant
* (g) `excluded` only

## Decision Outcome

Chosen options: (a), (c) and (e).

`previewSpendingGroup` takes a `match` and an optional `cardsBy`, nothing else, because that is what #45 stores. Each month is read on its own through `readSpendingPeriod`, the reader behind `summarizeTransactions` and `compareSpending` (ADR-0006, ADR-0010), grouped by `aggregate` on the month axis and shaped by the summary's own group formatter. A month is therefore, by construction, the summary of that month. The preview never classifies a row itself, so a new outcome such as money set aside appears in it with no change here.

The diagnostics come from one more query, `flagMatch`, which returns every row of the window that meets some condition of an `any` rule with one flag per condition, computed by the same SQL fragments the filter uses. JS only combines the flags. From them the preview reports, per rule, the rows it caught that survived the excludes (a row two rules catch counts under both); per exclude, what it removed; the top 10 counterparties, by CPF/CNPJ when the row has one and by description otherwise; and two near-miss blocks. `excluded` holds rows a rule caught and an exclude removed, with the excludes that did it. `partial` holds rows no rule caught that met some but not all conditions of a rule with two or more, with the missing conditions. Each block has a count, a total and up to 20 rows, largest first. Every money figure goes through `groupRows`.

### Consequences

* Good, because a preview month and a summary month cannot disagree: they are the same read and the same formatter.
* Good, because the default shows the number a saved group will report.
* Good, because the agent sees the rows a match drops or nearly catches and can fix the rule before answering.
* Bad, because the default differs from `summarizeTransactions`, so the agent must pass `cardsBy` to compare the two. The description says so.
* Bad, because the diagnostics are by purchase date over the whole window even in bill mode. Attributing near-miss rows to bills would need a second attribution path.
* Bad, because a call makes seven period reads plus the flag query.
* Bad, because a broad rule can put hundreds of rows in `partial`, and only 20 reach the wire.

This refines ADR-0006 and ADR-0010: it is one more tool reading spending through their single period reader. It edits neither.

### Confirmation

`tests/mcp/tools/preview-spending-group.test.ts` asserts, for every month of a fixture with a purchase moved between months by its bill, that the preview month deep-equals `summarizeTransactions` for that month, by date and by bill. It also covers the near-miss blocks, the 20-row cap and the rule counts. `tests/mcp/match.test.ts` calls the tool through the assembled server.

## Pros and Cons of the Options

### (a) Six full months plus the current one

* Good, because six closed months show whether a monthly total is stable, and the current one shows where this month stands.
* Bad, because seven months is one more read than the issue's literal reading.

### (b) Five full months plus the current one

* Good, because it is closer to "six months" read literally.
* Bad, because it gives one month less of history.

### (c) Default by purchase date

* Good, because it tests the figure #45 will count.
* Bad, because it differs from the summary's default.

### (d) Default by bill

* Good, because it is consistent with `summarizeTransactions`.
* Bad, because it tests a number the saved group will never report.

### (e) `excluded` and `partial` row samples

* Good, because they show both ways a match goes wrong: an exclude that removes too much, and a rule that is too strict.
* Bad, because the payload grows with up to 40 rows.

### (f) Grouped by merchant

* Good, because it is compact.
* Bad, because the issue asks for the rows, and a merchant total hides which rows were dropped.

### (g) `excluded` only

* Good, because it is simpler.
* Bad, because it never shows a row that satisfies part of a rule, which is the usual sign that a rule is too strict.
