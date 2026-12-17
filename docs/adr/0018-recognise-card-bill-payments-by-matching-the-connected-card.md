---
status: accepted
date: 2026-12-16
decision-makers: Marcus Xavier
---

# Recognise a card bill payment by matching the checking debit to the connected card's credit (refines 0002 and 0011)

## Context and Problem Statement

Issue #43: paying a card bill from a checking account counted as spending, on top of the card purchases the bill was made of. The same money counted twice. On the card side, some payments counted as income.

The exclusion trusted Pluggy's label. `isSelfTransfer` left out any row whose resolved subcategory was credit card payment (`05100000`, ADR-0011). Only some banks label the checking debit that way. Elsewhere it arrives as a plain transfer (`05000000`, no subcategory), and the card's credit arrives as an internal transfer, as something else entirely, or with the label. The label can't be trusted on either side.

The rows themselves can. Over a year of real data, every checking debit labelled as a bill payment had exactly one credit of the same amount on a connected card, on the same day or one day apart, always on the same connection, and no bill was paid in parts.

`classify` in `core/aggregate.ts` is the one place that decides whether a row is spending, income, saved or neither (ADR-0002, ADR-0013), and `compareSpending` must equal two `summarizeTransactions` calls (ADR-0006). Both records stand. This one changes what feeds the exclusion and edits neither.

## Decision Drivers

* The rule lives once, in `classify` (ADR-0002), so every tool, every `groupBy` and both `cardsBy` modes agree.
* `compareSpending` still equals two summaries (ADR-0006).
* A correction the user makes always wins (ADR-0011, ADR-0013).
* Nothing is recognised by one bank's description text (ADR-0013).
* A payment to a card that isn't connected is the only record of that spending, so it must keep counting.

## Considered Options

* Match the checking debit to a connected card's credit by exact amount and date, one to one (chosen)
* Keep trusting `05100000`
* Description text (`PAGAMENTO DE FATURA`, `DEB. AUTOM.`)
* Pluggy's `operationType`
* The bill's own payment list from `getBills`
* Amount and window without one to one
* Allow partial or summed payments
* Let the label still exclude an unmatched checking debit
* Let a correction release the partner too

## Decision Outcome

Chosen option: a match. A checking-account debit and a connected card's credit of exactly the same amount (`debit.amountCents === -credit.amountCents`), at most three days apart, both dated no later than today, are one bill payment. A row is in at most one pair. When pairs compete, the one within a single connection wins, then the one fewer days apart, then the lower debit id and the lower credit id. The order is total, so the result does not depend on row order. A payment across banks still pairs when it is the only candidate. Only `BANK` and `CREDIT` rows take part.

The pairing lives in `core/bill-payment.ts` and reads structure only: account type, connection, date, amount, id. `readSpendingPeriod` stamps `billPayment: true` on both sides, the way bill mode stamps `billMonth` (ADR-0010). Its candidates come from a read of its own over every checking account and card, six days either side of the rows returned, and that read ignores every filter of the request (`accountType`, `accountSubtype`, `categories`, `search`, amounts, `match`). A summary of the checking account alone still has to see the card's credit to know the debit was a bill payment. The `withoutSubcategory` report goes through the same read, and `previewSpendingGroup` stamps its diagnostic rows with the same helper, so its rule hits and counterparties agree with its monthly totals.

`RULES` gains one line, after the savings pot and before own transfers and investments: a stamped row is `excluded` unless its category came from a manual correction (`override` or `counterparty`). A correction moves only the corrected row. Its partner stays out, because the pairing ignores categories and the corrected row still consumes it.

For checking-account debits, the match now decides. The totals use a new predicate, `isExcludedTransfer`. It is `isSelfTransfer` minus one case: an uncorrected checking debit whose only claim to be a bill payment is the `05100000` label. Without a matching credit on a connected card, that debit counts as spending. The label still excludes card-side rows of either sign, checking-account credits, and any row the user corrected to `05100000`, by row or by counterparty. `isSelfTransfer` itself is unchanged, and recurring payments, bill rows and the bill summary keep using it.

### Consequences

* Good, because a bill payment leaves `spent` and `received` whatever the bank calls either side, on every axis, in both card modes and in the comparison.
* Good, because the rule is one line in `RULES`, so the groups still add up to the totals and the paired rows stay in their group's total and count.
* Good, because a payment to a card that isn't connected keeps counting.
* Good, because a correction still decides its own row.
* Bad, because a refund or transfer of exactly the same amount within three days of a card credit is hidden. In the real data every such pair was a real payment, and the same-connection tie-break limits the damage when one competes with a real payment.
* Bad, because a card credit paid from an account that isn't connected stays in `received`. That is out of scope here and has a follow-up issue.
* Bad, because a debit synced before its card's credit counts as spending until the card syncs. `dataThrough` already says how fresh each connection is.
* Bad, because a pair that straddles a period edge leaves each period on its own side, and the six-day candidate window keeps the one-to-one choice stable only for chains of two rivals. A chain of three equal amounts within nine days across two banks could pair differently in two adjacent periods.
* Bad, because a user whose card isn't connected and whose bank labels the debit `05100000` now sees that payment as spending. This is intended: it is the only record of the money.
* Bad, because every spending read makes one more indexed range read for candidates.
* Neutral, because recurring payments and the bill summary keep the label: they don't read the totals.

### Confirmation

The acceptance tests for #43 pin the pairing table (zero to three days, four days, one cent, wrong side, future rows, every tie-break in several input orders), the order of `RULES`, `isExcludedTransfer` per category source, an end-to-end run through the MCP server over every `groupBy` and both `cardsBy`, the request filters that must not hide a partner, the period edge, the preview diagnostics, and the correction cases on real files. The recurring-payment and bill tests that use an unmatched `05100000` debit pass unchanged. A live check on real data confirmed that the labelled payment debits leave the totals.

## Pros and Cons of the Options

### Match by exact amount and date, one to one

* Good, because it reads fields every bank sends, so it works whatever the label.
* Good, because one to one with a total order gives the same answer for any row order.
* Bad, because it needs a candidate read that ignores the request's filters.

### Keep trusting `05100000`

* Good, because it costs no code.
* Bad, because it misses most banks' payments, which is the bug.

### Description text

* Good, because it catches today's banks.
* Bad, because it is one bank's wording and breaks silently when that wording changes. ADR-0013 already rejected this for savings pots.

### `operationType`

* Good, because it is structured.
* Bad, because on the debit side it varies by bank, and it is missing from most card credits.

### The bill's payment list

* Good, because it is the bank's own statement.
* Bad, because it is only fetched live, in bill mode, and is not cached. One connected card lists no payments, and one bill's list did not include the payment.

### Amount and window without one to one

* Good, because it is simpler.
* Bad, because one card credit could hide two debits.

### Partial or summed payments

* Good, because it would catch a bill paid in two parts.
* Bad, because no such payment exists in the data, and false matches grow fast with sums.

### The label still excludes an unmatched checking debit

* Good, because nothing changes for banks that label correctly.
* Bad, because it contradicts "a payment to a card that isn't connected still counts".

### A correction releases the partner too

* Good, because it is symmetric.
* Bad, because correcting one row would silently move another.

## More Information

This refines ADR-0002 (the rule table gains a line) and ADR-0011 (the `05100000` leaf no longer excludes an uncorrected checking debit on its own). ADR-0010's bill attribution and ADR-0013's `RULES` order are reused as they stand.
