# [BE] Paying a card bill from a checking account counts as spending, on top of the card purchases

**Type:** Bug
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#43](https://github.com/MarcusXavierr/cata-centavo/issues/43)
**Status:** created
**Size:** to be estimated after investigation
**Related:** [#50](https://github.com/MarcusXavierr/cata-centavo/issues/50) (money set aside; independent, but both change `classify`)

## Goal

When the user pays a connected card's bill from a checking account, `summarizeTransactions` and `compareSpending` count that money again, after the purchases on the card were already counted. Leave the payment out of `spent`, and leave the matching credit on the card out of `received`.

## Context

Card purchases count as spending on the card account. The checking-account debit that pays the bill is meant to be excluded ([ADR-0002](../adr/0002-transaction-grouping-axes.md)), and `isSelfTransfer` in `src/core/self-transfer.ts` excludes it only when the resolved subcategory is `05100000` (credit card payment). On XP, Nubank and Mercado Pago, Pluggy files the debit as plain Transfers (`05000000`, no subcategory), so it counts. In the 12 months to November 2026 that added up to R$ 17.8k of `spent` (XP R$ 9.4k, Nubank R$ 8.2k, Mercado Pago R$ 0.3k). The card side has the same problem in reverse: Santander's automatic debit credits the AAdvantage card as `DEB. AUTOM. DE FATURA EM C/C`, subcategory `05060000` (Transfer - Internal), and that counts as R$ 11.6k of `received`. The Nubank card's own `PAGAMENTO DE FATURA` credit is `05100000` and is already excluded.

Mercado Pago reserves (`DINHEIRO RESERVADO`, `DINHEIRO RETIRADO`) were part of this issue before. They are the same case as the Nubank caixinha, so they moved to [#50](https://github.com/MarcusXavierr/cata-centavo/issues/50), the ticket about money set aside.

## What needs to happen

Recognise a bill payment by matching it against a connected card instead of trusting the leaf. A checking-account debit and a card credit with the same amount, a few days apart, are one bill payment. `Bill.payments` is only kept as a sum and a count today (`paymentsCents`, `paymentCount` in `src/pluggy/mapper.ts`), so the match probably runs on the card's credit rows. A payment to a card that is not connected has no card row to match, and keeps counting: it is the only record of that spending. A manual category correction still wins over the match.

## Acceptance criteria

* Over December 2025 to November 2026, the `PAGAMENTO DE FATURA` debits on XP, Nubank and Mercado Pago contribute nothing to `spent`, in `summarizeTransactions` and `compareSpending`, under every `groupBy` and both `cardsBy` modes.
* The `DEB. AUTOM. DE FATURA EM C/C` credits on the AAdvantage card contribute nothing to `received`.
* A bill payment for a card that isn't connected still counts as spending.
* A row the user corrected to another category follows the correction, not the match.
