---
status: accepted
date: 2026-12-20
decision-makers: Marcus Xavier
---

# Count credit card spending by the bill it landed on

## Context and Problem Statement

"How much did I spend in November?" was answered by purchase date on every account. For a checking account that is the right answer. For a credit card it is not what the user means: they think of the card in bills, and a purchase on 3 December that lands on the bill running from 9 November to 8 December belongs, to them, to November. Issue #41 asks `summarizeTransactions` and `compareSpending` to count card rows that way.

Two questions need an answer. Which month is a bill named after, and where do the bill dates come from? The cache has no bill table, and nothing in it stores a closing day.

This refines ADR 0006 (the `compareSpending` equality with two `summarizeTransactions` calls must hold in both counting modes) and ADR 0002 (what a month group means for card rows). It supersedes neither.

## Decision Drivers

* `compareSpending` must still equal two `summarizeTransactions` calls with the same filters (ADR 0006).
* Only card rows move. A PIX on 3 December stays in December.
* Pluggy's `getBills` returns at most 12 bills, while the cache holds 16 to 17 `billId`s per card. 14 old bills (610 rows) carry a `billId` that `getBills` no longer returns.
* Closing dates drift a few days from month to month (07 to 10, 23 to 26). One card publishes no `closingDate` at all.
* No schema change and no bill cache: the cache only stores what Pluggy returns about transactions.

## Considered Options

* Date only: keep today's behaviour
* Bill named by its due month
* Bill named by the month its cycle starts in
* A flag on `compareSpending` only
* Bill mode, off by default
* Bills cached in `cache.db`
* `billForecastDate` as the cycle tag
* Midpoint naming, live `getBills`, closing-day fallback, whole months only

## Decision Outcome

Chosen option: "Midpoint naming, live `getBills`, closing-day fallback, whole months only", because it is the only option that names every bill the way the user does, needs no new storage, and keeps ADR 0006's equality by construction.

* A bill is named after the month holding most of its cycle. With a closing date, a closing day of 16 or later names the closing month and 15 or earlier names the month before it: 9 Nov to 8 Dec is November's, 26 Oct to 24 Nov is November's, 13 Oct to 12 Nov is October's. A bill with no `closingDate` is named after the month before its due month. `src/core/bill-attribution.ts` holds the rule.
* Bill dates come from a live `bank.getBills(account)` per card in scope, once per tool call, the same precedent as `listInstalmentPlans`. A card row is placed by its own bill when `getBills` returns it, by the open cycle when it has no `billId`, by the card's closing day (the newest published one, else the stored one) when its bill is too old to be returned, and by its own month when none of those is known.
* Bill mode is the default (`cardsBy: "bill"`) and applies only to ranges made of whole calendar months. Any other range counts cards by date and says so in `cardsByNote`.
* The open bill counts only the rows cached so far and is marked `partial`, with `closesOn` when its closing date is known. Rows dated after today stay in `upcoming`, where their date puts them.
* Each card's `billWindow` runs from the day after the previous closing date to the latest closing date counted. It describes the cycles, not a date filter: a purchase dated on a closing day can sit on either bill. In the cache, 128 such rows landed on the next bill and 37 on the bill that closed that day, so the closing-day fallback puts them on the next bill.
* Both tools read a range through one function, `readSpendingPeriod` in `src/mcp/tools/spending-period.ts`, so each `compareSpending` period decides its mode exactly as a `summarizeTransactions` call over the same range would.
* The store's `TransactionFilter` gains `undatedAccountIds`: those accounts' rows come back whatever their date, so a bill's rows dated in the next month are read.
* `groupBy: "month"` groups a card row counted by bill under its bill's month, so the month groups add up to the same months the range was asked in.

### Consequences

* Good, because "November" means November's bill for cards and November's dates for everything else, in both tools.
* Good, because no table, migration or cache invalidation is added.
* Good, because each card's `billWindow` shows which days were counted, so a figure can be checked against the bank app.
* Bad, because every bill-mode call asks Pluggy for each card's bills. A Pluggy outage now fails a summary that has cards in scope, with the same `Cannot read transactions` error a failed sync gives.
* Bad, because a bill-mode call reads each card's whole history from the cache and filters it in memory.
* Bad, because a row on a bill older than the 12 `getBills` returns is placed by today's closing day. If the card's closing day moved since then, that row can land a month off.
* Neutral, because a range that is not whole months counts cards by date and says so, rather than failing.
* Neutral, because the day-15 cutoff is a fixed rule, not a day count. It matches the majority for every cycle except those closing on 14 or 15 March, whose February part is a day or two shorter than its March part; those bills are named after February.

### Confirmation

* `tests/mcp/tools/transactions.test.ts`: a December card purchase on November's bill counts in November while a December PIX stays in December; every card follows its own cycle, old bills fall back to the closing day, the open bill is partial; a non-whole range counts cards by date and asks for no bills.
* `tests/mcp/tools/compare-spending.test.ts`: `compareSpending` equals two `summarizeTransactions` calls in both modes and asks for each card's bills once.
* `tests/mcp/server.test.ts`: the same equality and November's bill window through the assembled server.
* `tests/core/bill-attribution.test.ts`: the naming rule, every open-cycle source, the closing-day fallback and an unknown window.
* `tests/storage/transactions.test.ts`: `undatedAccountIds` returns a card row outside the range and still bounds every other account.
* `tests/core/calendar.test.ts`: whole-month ranges, month and day arithmetic across year ends and leap years.
* Both tool test files: `groupBy: "month"` puts a card purchase under its bill's month in bill mode and under its own month by date.

## Pros and Cons of the Options

### Date only

* Good, because nothing changes and both tools stay simple.
* Bad, because a card purchase counts in a month whose bill it is not on, which is the bug in #41.

### Bill named by its due month

* Good, because the due month is on every bill, closing date or not.
* Bad, because the bill from 9 Nov to 8 Dec, due 15 Dec, would be December's: the user spent the money in November.

### Bill named by the month its cycle starts in

* Good, because it is a simple rule.
* Bad, because 26 Oct to 24 Nov would be October's though only six of its thirty days are in October.

### A flag on `compareSpending` only

* Good, because `summarizeTransactions` would not change.
* Bad, because it breaks ADR 0006: the comparison would no longer equal two summaries.

### Bill mode, off by default

* Good, because no existing answer changes.
* Bad, because the agent would have to know to ask for it, and the default answer to "how much did I spend in November" would stay the wrong one.

### Bills cached in `cache.db`

* Good, because a bill-mode call would not reach Pluggy.
* Bad, because it adds a table, a migration and its own freshness rules, for at most one `getBills` per card per call.
* Bad, because the cached bills would still stop at the 12 Pluggy returns, so the closing-day fallback is needed either way.

### `billForecastDate` as the cycle tag

* Good, because it is already on the row, with no call to Pluggy.
* Bad, because the cache shows it unusable: inside one `billId` it carries two different months on two cards, and it is null on every row from May to August 2026.

### Midpoint naming, live `getBills`, closing-day fallback, whole months only

* Good, because it names every bill the way the user does and needs no new storage.
* Good, because one shared reader keeps the two tools equal.
* Bad, because it costs a `getBills` per card per call and reads card history unbounded by date.

## More Information

* ADR 0006, which this refines: its equality now holds per counting mode.
* ADR 0002, which this refines: in bill mode a card row's month is its bill's month, not its date's.
* Issue #41.
