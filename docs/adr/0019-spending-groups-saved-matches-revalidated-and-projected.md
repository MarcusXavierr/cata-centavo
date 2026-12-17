---
status: accepted
date: 2026-12-17
decision-makers: Marcus Xavier
---

# Save spending groups as normalized matches in data.db, revalidate them on every read, and project the month from scheduled items plus the usual variable rest (refines 0015 and 0016)

## Context and Problem Statement

Issue #45: an agent that builds a `match` for "delivery" or "the car" (ADR-0015) and checks it with `previewSpendingGroup` (ADR-0016) has to build it again next session, and the rebuilt match drifts. Two sessions give two different delivery totals. The user wants the match kept under a name, with a purpose and an optional monthly limit, and a daily check that says, for every group at once, whether anything deserves a message.

Three things had to be decided together. Where and in what form a group lives, given that the match grammar and the regex policy will keep changing. What a group's total is, so it never disagrees with `summarizeTransactions`. And how to say where the month is heading without the linear pace the issue rules out: one purchase on the 5th, extrapolated, looks like three times the limit.

A probe over the author's own cache shaped the projection. A quiet account's newest row was 8 to 15 days older than its last sync, so "newest row" understates how far a connection's data reaches. None of 215 card instalments carried the original purchase date. Only 2 rows in the whole cache were dated in the future, so future instalments can't be read off the cache. One connection had been stale since September.

## Decision Drivers

* A group's total is the total `summarizeTransactions` gives for the same match and month, through the same read (ADR-0006, ADR-0016), bill payments (ADR-0018) and money set aside (ADR-0013) included.
* A saved group survives a cache rebuild, and a change in the grammar never makes saved data unreadable.
* One broken group must not hide the others from the daily check.
* No network call beyond what every spending tool already makes.
* No linear pace, anywhere.
* A stale bank is said out loud, not guessed at.

## Considered Options

* Normalized match in `data.db`, revalidated on every read, groups evaluated one by one, projected from scheduled items plus the median usual rest (chosen)
* A `matchVersion` field with converters
* Refuse the whole status when any group is broken
* Data-through as the newest row of each connection
* Projection unavailable while any connection of the group is stale (the issue's original AC6)
* Stale connections listed without marking the projection
* A linear pace
* Project instalments by bill cycle

## Decision Outcome

Chosen option: the first one. Each element below is one paragraph of the decision.

Storage. A group is a row in `data.db` (`spending_groups`, DATA migration 4) holding its name, a folded name key that is `UNIQUE`, the purpose, the match as the JSON of `normalizeMatch`, and the limit in cents. There is no version field. Every read parses the stored JSON with today's `matchInput`, so today's grammar and regex policy apply, and, where accounts are loaded, checks every `accountId` against the connected accounts. A group that fails comes back with `problem` and no numbers. A future grammar change that would refuse a stored match ships with a DATA migration that rewrites the stored JSON, so the rewrite happens once and is tested once.

Isolation. `getSpendingGroupsStatus` evaluates each group on its own. A refused match, an account that is no longer connected, or a query that throws (a regex the SQL function now refuses) becomes that group's `problem`, and every other group comes out whole. An unavailable connection doesn't refuse the call either: it is reported at the top with a notice. Mixed currencies still refuse it, because nothing can be added up.

Purchase date. A group counts card purchases by purchase date. Passing `group` to `summarizeTransactions` or `compareSpending` makes `cardsBy: "date"` the default, and an explicit `cardsBy` still wins. The status reads each month through `readSpendingPeriod` in date mode, so its `spent` equals a summary with the group and the same month.

Data through. A connection's data-through day is the day before its last sync, as a São Paulo day, never after today. It is not the newest row: a quiet account would otherwise look days behind and shift the cut-off back.

Stale connections. A stale connection never makes the projection unavailable. The projection is computed from the fresh connections. When a stale connection holds rows of the group in the six full months plus the current one, the projection carries `incomplete: true` with that connection and the reason. A stale connection whose rows of the group are all older is only listed under the group's `staleConnections`.

Coverage. An earlier month counts for the projection when every fresh connection of the group covers it whole: its first cached row on or before the month's first day, and its data-through day on or after the month's last. Stale connections are left out of that judgement. With fewer than three covered months the projection is unavailable with the reason, and `committed` is still given.

The usual rest. The cut-off is the oldest data-through day among the group's fresh connections, capped at the status day. For each covered month, the variable rest is what the group spent after the cut-off's day of the month through the month's end, on fresh connections only, leaving out scheduled rows. The projection is `committed` plus the median of those rests, with the smallest and largest as `min` and `max`.

Scheduled. A row is scheduled when it carries an instalment counter or is an occurrence of an active recurring debit. `committed` is what was spent plus the scheduled items of the group expected this month that have not posted, each `late: true` once its day is on or before the cut-off. A counter that restarts at 1 after completing is a fee, which recurring detection already reports (ADR 0009), so it is projected once, as the recurring charge, never also as an instalment.

Next instalment. The next instalment is expected on the same day of the month as the latest posted one, a month later, for the same amount, read from the cache with no bank call. A cached instalment already dated later this month is the item itself, never a projected duplicate.

Spending only. The limit, its status and the projection read only spending. `status` is `over` above the limit and `approaching` from 80% up to the limit itself, from what was actually spent. Money set aside is shown as `saved`, the way `summarizeTransactions` shows it.

### Consequences

* Good, because one group gives one number across `getSpendingGroupsStatus`, `summarizeTransactions`, `compareSpending` and `listTransactions`.
* Good, because a broken group fails alone, and the agent is told which tool fixes it.
* Good, because the projection needs no network call and no pace.
* Good, because the stored JSON is the exact wire shape of `match`, so what `listSpendingGroups` shows is what `updateSpendingGroup` accepts.
* Bad, because a group's `problem` only shows when someone reads it; nothing warns at the moment a release tightens the regex policy.
* Bad, because a bank that posts rows days after its sync makes the cut-off later than the data really reaches, and the projection slightly understates.
* Bad, because a bank that moves an instalment to another day of the month gives a false `late` for a few days.
* Bad, because a weekly recurrence that already charged once this month adds nothing more for the month.
* Bad, because a stale bank's missing days are flagged, never estimated: an `incomplete` projection can be low.
* Bad, because `listSpendingGroups` loads no accounts, so it cannot flag a group naming an account that is no longer connected; the status and the `group` filter do.
* Neutral, because with no fresh connection holding the group's rows every earlier month counts as covered, and the cut-off is the status day.

### Confirmation

`tests/mcp/tools/spending-groups-status.test.ts` checks the status against `summarizeTransactions` for the current and a past month, the bill-payment and `saved` cases, isolation of broken groups, and every projection rule above (one early purchase, daily spending, an instalment before and after it posts, a late recurring charge, a connection three days behind, stale connections inside and outside the window, too little history, the median). `tests/core/group-coverage.test.ts` and `tests/core/spending-projection.test.ts` pin the pure rules. `tests/storage/spending-groups.test.ts` and `tests/storage/migrations.test.ts` check that a group survives a cache rebuild and that a data file at version 3 migrates to 4.

## Pros and Cons of the Options

### A `matchVersion` field with converters

* Good, because the version of every stored match is explicit.
* Bad, because it needs conversion code for versions that don't exist yet, and every reader has to know about all of them.
* Bad, because the DATA migrations already version `data.db` as a whole; a second scheme for one column duplicates it.

### Refuse the whole status when any group is broken

* Good, because it is simple and impossible to miss.
* Bad, because one bad regex hides every other group from the daily check, which is the one call that should always answer.

### Data-through as the newest row of each connection

* Good, because it is what the issue's text says and what `dataThrough` means in the other tools.
* Bad, because a quiet account's newest row trails its sync by 8 to 15 days in real data, which pulls the cut-off back and makes the usual rest cover days that are already known.

### Projection unavailable while any connection of the group is stale

* Good, because it is honest: no number is given that might miss a bank.
* Bad, because a bank stale for months leaves the group with no projection for months, even when the fresh banks carry almost all of its spending.

### Stale connections listed without marking the projection

* Good, because there is always a number.
* Bad, because an agent reading the projection can't tell that it leaves a bank out, unless it cross-checks a separate list.

### A linear pace

* Good, because it is one line of arithmetic.
* Bad, because one purchase on the 5th looks like three times the limit, and a bill paid early in the month looks like a runaway. The issue rules it out.

### Project instalments by bill cycle

* Good, because it lines up with the bills `getBillSummary` reports.
* Bad, because it needs a bank call per card, and a bill-cycle date is not the day the instalment shows up by purchase date, which is how groups count.

## More Information

Refines ADR-0015 (a stored group is the `match` object, normalized) and ADR-0016 (the status reads months the way the preview does, by purchase date). The tools are `saveSpendingGroup`, `updateSpendingGroup`, `deleteSpendingGroup`, `listSpendingGroups` and `getSpendingGroupsStatus`, plus `group` on `summarizeTransactions`, `listTransactions` and `compareSpending`. Plan: `docs/plans/2026-12-17-spending-groups-plan.md`.
