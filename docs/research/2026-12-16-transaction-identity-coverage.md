# Transaction identity coverage: merchant, raw description and card number

**Date:** 2026-12-16
**Scope:** read-only calls to `/v2/transactions` for the author's five configured items (all connector 200, MeuPluggy). Raw responses stayed on the probing machine. This note records counts and percentages only: no card digits, no CNPJs, no names, no ids.
**Question:** for each identity field Pluggy can send on a transaction, how often does it actually arrive, per account type? Issue #23 asked for the merchant, the raw description and the card's last four digits in `getTransactionDetails`, and ADR-0001 §12.1's field table had gone stale twice.

## Method

One throwaway script walked every connection's full transaction history: 5 connections, 11 accounts, 3,323 rows dated from 2025-07 to 2027-01 (future card instalments included). It printed counts only and is not committed. Two smaller scripts of the same kind counted distinct cards per card account and the enum-like fields we don't read yet.

## Coverage by account type

| Field | BANK (1,174 rows) | CREDIT (2,149 rows) |
|---|---|---|
| `merchant` (any member) | 0 (0%): the block never arrives filled | 0 (0%) |
| `descriptionRaw` present | 1,108 (94.4%) | 2,145 (99.8%) |
| `descriptionRaw` differs from `description` | 0 | 0 |
| `creditCardMetadata.cardNumber` | n/a | 2,134 (99.3%), always exactly four digits, unmasked |
| `paymentData` | 1,108 (94.4%) | 11 (0.5%) |
| Counterparty document (already shown) | 546 (46.5%), 186 of them CNPJs | n/a |
| Counterparty name (already shown) | 211 (18.0%) | n/a |
| Counterparty account / branch / ISPB (not read) | 495 (42.2%) / 495 (42.2%) / 516 (44.0%) | n/a |

The 66 bank rows without `descriptionRaw` all belong to the one item that had stopped syncing. Where `descriptionRaw` arrives it is byte for byte the same as `description` on every row of both account types.

## What changed since July

On 2026-07-26 `merchant` arrived on 393 of 1,751 rows (22.4%), with the CNPJ filled on all of them, and `descriptionRaw` on 96.7%. Nobody compared the raw description to `description` then. The 2026-12-13 endpoints probe already found `merchant` on 0 of 3,244 rows. Three days later it is still 0 of 3,323. Pluggy's enrichment block is gone from this wallet, and with it two thirds of what issue #23 expected to show.

The raw description adds nothing today either. The text a user reads as "raw", like a payment processor prefix followed by the shop's legal name and an instalment counter, already arrives in `description`. What looks cleaned up is our own `descriptionNorm`, not anything Pluggy did.

## Cards per card account

Distinct last fours per card account, across the four card accounts with rows: 2, 11, 2 and 3.

* The first account splits its purchases between two cards over 17 bills, roughly three to one: a holder's card and an additional or fixed virtual card.
* The second has eleven: two used more than a hundred times each, two a dozen or so times, and seven used three times or fewer, which is what single-use virtual cards look like.
* The third splits about four to one between two cards.
* The fourth has one card for almost every row and two seen once each.

In every card account exactly one last four matches the account's own `number`. So the last four tells the holder's card apart from additional and virtual ones, which no other field does.

## Fields seen and not read

These arrive and are left out of scope for #23. Counts are rows where the field is present.

* `creditCardMetadata.paymentType`: `SINGLE` on 618 rows, `INSTALLMENT` on 79.
* `creditCardMetadata.transactionDateTime`: 723 rows.
* `creditCardMetadata.billPostDate`: 715 rows.
* `otherCreditsType` and `feeTypeAdditionalInfo`: seen, not counted.
* `operationTypeAdditionalInfo`: 54 bank rows and 46 card rows, a mix of codes and free text.

## Where it landed

* Issue #23: `getTransactionDetails` now returns `card.lastFour`, plus `merchant` and `descriptionRaw` when there is something to show.
* [ADR-0021](../adr/0021-carry-transaction-identity-on-measured-coverage.md) replaces ADR-0001 §12.1's field table with the numbers above.
