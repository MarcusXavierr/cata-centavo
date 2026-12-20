---
status: accepted
date: 2026-12-19
decision-makers: Marcus Xavier
---

# Recognise a card bill payment from the card's cached bill when no checking debit matches (refines 0018)

## Context and Problem Statement

Issue #55: a card bill paid from an account that isn't connected counts as income on the card. ADR-0018 recognises a bill payment by pairing a checking-account debit with the connected card's credit. When the paying account isn't connected there is no debit to pair with, so the card's credit stays in `received`. ADR-0018 listed this as a known bad consequence and left it to this issue.

ADR-0018 also considered the bill's own payment list and turned it down for #43. The list was only fetched live, only in bill mode, and never cached, so a rule built on it would have made `cardsBy: "date"` and `cardsBy: "bill"` disagree.

A probe over a year of real data settled what the list can do. Every payment a bill listed had exactly one card credit of the same amount on the same day. No field on the card row identifies the payment by itself: the category is a plain transfer on some payments and on purchase reversals alike, and on one payment it was something else entirely; the operation type and the payment details are missing from the rows that matter; and the row's own `billId` names the next bill, the one the payment shows up on, rather than the bill it paid. None of the refunds or reversals matched a listed payment. Some cards list no payments at all, and most listed payments describe credits ADR-0018's pairing already finds, so the list can add to the pairing but cannot replace it.

## Decision Drivers

* `classify` stays the one place that decides spending, income, saved or neither (ADR-0002).
* `compareSpending` still equals two `summarizeTransactions` calls (ADR-0006).
* `date` and `bill` modes agree on `received` for the credit (the issue's acceptance criteria).
* A correction the user makes wins, on the corrected row only (ADR-0018).
* Nothing is recognised by one bank's description text (ADR-0013).
* Refunds and reversals stay income.
* There is one copy of each card's bills, so the totals and the bill tools cannot disagree.

## Considered Options

* Cache each card's bills with their payment lists, and stamp an unpaired card credit the list names (chosen)
* Treat a card credit filed as a plain transfer (`05000000`) as a payment
* Description words
* `operationType`, `operationTypeAdditionalInfo` or `paymentData`
* The row's own `billId`
* The live list, in bill mode only
* Cache the bills for the exclusion only, and leave the bill tools live
* Fail the refresh when the bills request fails
* Mark the bills fresh after a failed request
* Only stamp credits filed as transfers or uncategorised
* Allow three days, like ADR-0018

## Decision Outcome

Chosen option: cache the bills and stamp from them.

Each card's bills, with the payments they list (payment id, amount, UTC payment day and mode), are saved in `cache.db` by the card's transaction walk. CACHE migration 8 adds the `bills`, `bill_payments` and `bill_sync` tables. Bills carry their own freshness stamp next to the transactions' stamp. When the bills request fails, the walk still saves the transactions, keeps the last saved bills, writes no bills stamp and logs a warning, so the next load asks for the bills alone. A failed bills request never makes a card's transactions unavailable.

Every bill reader uses that one copy: the by-bill windows of the totals, the new check, `getBills`, `getBillSummary` and `listInstalmentPlans`. Their output keeps its shape. `getBills` now refreshes its connection first, like `getBillSummary`, and answers with an error rather than an empty list when the card's bills were never saved, because an empty list means a bank that publishes no bills.

After ADR-0018's pairing, a card credit it left unpaired gets the same `billPayment` stamp when the card's cached bill lists a payment on the same card, of exactly the same amount, on the same day. Each listed payment stamps at most one credit. A payment listed on two bills counts once, by its id, or by its bill and place when the bank sends no id. Within one card, amount and day, the credits the pairing already paired take the listed payments first, then the rest go by id; the order is total, so the result does not depend on row order. The listed payments are read over the same window as the pairing's candidates, for every connected card, ignoring the request's filters. Nothing in the read depends on `cardsBy`, so both modes agree by construction.

No category is checked: a credit the bill lists leaves `received` whatever Pluggy filed it under. `RULES` doesn't change. A row the user corrected, by row or by counterparty, still follows the correction.

### Consequences

* Good, because the issue's credit leaves `received` in both card modes, on every `groupBy`, in the comparison, the spending-group preview and the group status.
* Good, because refunds and reversals stay income: none of them matched a listed payment in the data.
* Good, because a tool call no longer fetches bills live, so a warm call in bill mode makes no bill request, and the bill tools and the totals read the same snapshot.
* Bad, because upgrading drops and refetches `cache.db` once.
* Bad, because each card walk makes one more request.
* Bad, because a card whose bank lists no payments keeps counting such a credit as income. There is no heuristic fallback, because no field on the row identifies the payment.
* Bad, because a refund of exactly the amount of a listed payment, on the same day and the same card, would be hidden.
* Bad, because the bills are only as fresh as the last sync. After a failed bills request the bill windows use the last saved bills, or the stored closing day when none were ever saved, until the next load succeeds.
* Bad, because `getBills` now waits for a cold walk of its connection, and answers with an error rather than an empty list when its bills were never fetched.
* Neutral, because the output of `getBills` doesn't change, and recurring payments don't read the stamp.

### Confirmation

The acceptance tests for #55 pin the matching table (same day, a day either side, one cent, another card, the wrong side, future rows, one payment against two credits in every input order, a payment repeated on two bills, a payment already spent on a paired credit), the category cases and the corrections, an end-to-end run through the MCP server over every `groupBy` and both `cardsBy`, the same totals in both modes on real files, the payment list from Pluggy's JSON through the client and the cache, the bills failure and its retry, and the cache rebuild. A live check on real data, comparing the base branch with this one by counts only, confirmed that the expected credits leave `received`, that nothing enters or leaves `spent`, that every refund and reversal stays `received`, that both modes move by the same amount, and that the bill tools answer exactly as before.

## Pros and Cons of the Options

### Cache the bills and stamp from them

* Good, because the bank's own statement says which credit paid a bill.
* Good, because one cached copy feeds every reader, read the same way in both card modes.
* Bad, because it needs a cache migration, a second freshness stamp, and one more request per card walk.

### A card credit filed as a plain transfer

* Good, because it needs no migration.
* Bad, because purchase reversals are filed the same way and would leave `received`, and it misses the payment Pluggy filed elsewhere.

### Description words

* Good, because they catch today's wording.
* Bad, because they are bank text and break silently when it changes (ADR-0013).

### `operationType`, `operationTypeAdditionalInfo` or `paymentData`

* Good, because they are structured.
* Bad, because they are absent from the rows this issue is about.

### The row's own `billId`

* Good, because it is structured.
* Bad, because it names the next bill, not the one the credit paid.

### The live list, in bill mode only

* Good, because it needs no cache.
* Bad, because date mode would never see it, so the two modes would disagree.

### Cache for the exclusion only, bill tools stay live

* Good, because fewer files change.
* Bad, because two copies of the bills can disagree, and the same bills are fetched twice.

### Fail the refresh on a bills error

* Good, because it is simple.
* Bad, because one flaky endpoint hides a card's transactions.

### Mark the bills fresh after a failure

* Good, because it never retries.
* Bad, because the credit counts as income until the bank syncs again.

### Only transfers or uncategorised credits

* Good, because it looks safer.
* Bad, because it puts the label above the structure, which ADR-0018 rejected, and it misses a payment the bill lists.

### Three days, like ADR-0018

* Good, because it tolerates a late posting.
* Bad, because every listed payment in the data was on the same day, and a wider window invites a refund of the same amount.

## More Information

This refines ADR-0018: the stamp gains a second source, and the option ADR-0018 turned down, the bill's payment list, is taken up now that the bills are cached. ADR-0018 itself is not edited. ADR-0010's bill attribution now reads the cached bills.
