# One instalment identity for the bill summary: real-data check, 2026-12-14

Issue #22 replaces how `getBillSummary` works out the instalments the open bill implies. The old code grouped open-cycle rows by `description | instalmentTotal` and dropped "wrapped" counters. The new code reads the plan identity `listInstalmentPlans` already uses. `committed` is a number the user reads, so the switch was only allowed if every per-card difference on real data had a named cause (decision 22-Q4). This note records the check. Cards are anonymised as A to E. Differences are given in instalment counts and as a percentage of the card's utilisation. No money values, account ids or merchant names appear.

## Method

`cata-centavo` has no sync command, so the cache was filled the way the tools fill it: `reader.load` over every configured connection, written to a throwaway cache and data directory so the user's own files were never touched. A small harness outside the repository then ran the bill-summary flow for every credit card (`cardRows`, a live `getBills`, `identifyOpenCycle`) and printed utilisation, materialized, implied, future and committed. It ran once against a checkout of `main` and once against this branch, on the same cache. The order was then reversed (branch first, then `main`) to rule out drift from the read-through cache. Both orders gave identical results.

On the branch the harness also lined up each old `description | instalmentTotal` key against the new plan groups covering the same open-cycle rows and tagged each difference with a cause. After the swap it ran a second time through the real `formatDerivedFigures` path, and ran `detectRecurringPayments` over every cached row on both checkouts.

The capture covered 11 accounts, 5 of them credit cards, all with an open cycle identified from the last closed bill, and 3269 cached rows.

## Accepted causes

A difference was acceptable only if it had one of these causes:

* Renewal: a counter that restarted at 1 after completing is a perpetual fee, so it no longer implies anything.
* Reversal: a position offset by a credit no longer counts.
* Removed wrap false positive: a second purchase from a merchant whose first purchase completed now counts again.
* Published-vs-anchor rounding: the new rule sums each position's published amount, where the old one multiplied the highest position's amount by a count. This can move the total by cents.
* Two concurrent purchases with the same raw description, collapsed by the old key. Two separate purchases under one description and the same number of instalments shared one `description | instalmentTotal` key, so the old rule counted them as one plan. Marcus added this cause after the first run turned it up. It is the bug AC4 exists to fix.

## Per card

| Card | Cached rows | Instalment rows | Plans whose implied figure changed | Implied, change | Future instalments, change | Committed, change | Cause |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| A | 260 | 32 | 0 | 0 instalments, 0.00% | 0.00% | 0.00% | none |
| B | 4 | 2 | 0 | 0 instalments, 0.00% | 0.00% | 0.00% | none |
| C | 15 | 4 | 2 | +1 instalment, +18.48% | 0.00% | 0.00% | concurrent same-description purchases |
| D | 257 | 20 | 0 | 0 instalments, 0.00% | 0.00% | 0.00% | none |
| E | 1588 | 159 | 0 | 0 instalments, 0.00% | 0.00% | 0.00% | none |

Card C holds two purchases of two instalments each, with the same raw description. They have different purchase instants, different amounts and different posting dates, and no credit offsets either one. Both sit at 1/2 on the open cycle, with 2/2 already forecast to a later cycle. The old key `description | 2` merged them into one plan and implied one remaining instalment. Plan identity separates them by purchase instant and implies one for each, so two.

The user-visible figures did not move on any card. On every card the rows already forecast to later cycles (materialized) are at least as large as the implied figure under both rules. Since `futureInstalments` is the larger of the two, Card C's higher implied figure stays hidden behind its materialized rows today. The fix matters on a card that does not materialize future rows.

Renewal, reversal, wrap and rounding differences did not occur in this capture. No open-cycle plan was a renewal, no reversal touched a position above the open one, and no row the old wrap rule flagged sat in an open-cycle plan.

## The known false positive (decision 22-Q1)

The new rule excludes renewal plans from the implied figure. Renewal is read off the counter, so a second purchase from the same merchant that has no `purchaseDate` and only one cached instalment, starting at 1 right after the first completed, is read as a renewal and implies nothing. ADR 0009 records this, and a characterization test in `tests/core/instalment-commitment.test.ts` pins it.

The real cache shows 0 such cases: no single-row renewal group without a purchase instant on any of the five cards.

## Recurring payments

`listRecurringPayments` moved from the wrap rule onto plan-identity renewal segments. On the same cache both checkouts found 20 recurrences, with none added, removed or changed. One recurrence includes instalment rows on both checkouts: the perpetual-fee case the rule exists to keep.

## Outcome

Every difference has a named cause, so the bill summary now uses `impliedInstalmentCents`, and `src/core/instalment-wrap.ts` is gone. See ADR 0009.
