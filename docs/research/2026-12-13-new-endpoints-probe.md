# Probe: endpoints not yet consumed (loans, investment transactions, recurring payments, identity, merchant)

**Date:** 2026-12-13
**Scope:** read-only calls against the author's five configured items (all connector 200, MeuPluggy). Raw responses stayed on the probing machine; nothing personal is recorded here.
**Question:** which of the candidate tools from the 2026-12-13 brainstorm have data behind them on this wallet today.

## Summary

| Endpoint | Status | Data on this wallet | Verdict |
|---|---|---|---|
| `GET /loans?itemId=` | 200 on 5/5 | 3 contracts on 2 items (2 personal loans, 1 overdraft limit) | **Build `getLoans`** |
| `GET /investments/{id}/transactions` | 200 on all 54 positions | 55 movements, but only on CDBs and one fund; 0 on every stock and treasury position | Build, scoped to what arrives |
| `POST enrichment-api/recurring-payments` | **403 `NOT_AUTHORIZED`** on 5/5 | — | Derive locally or drop |
| `GET /identity?itemId=` | 200 on 5/5 | `document` on 5/5; `financialRelationships.accounts[]` on 4/5 | Internal use only (self-transfer) |
| `merchant` on `/v2/transactions` | 200 | **0 of 3244 rows** | Ticket 04 loses its merchant half |

## Loans

All five items list `LOANS` in `item.products` although the connector's own `products` does not. Three contracts came back:

- `kind: LOAN`, `type: CREDITO_PESSOAL_SEM_CONSIGNACAO`, PRICE, 3/3 paid, outstanding 0.
- `kind: LOAN`, `type: CREDITO_PESSOAL_SEM_CONSIGNACAO`, PRICE, 1 instalment due, outstanding > 0, `dueDate` in the next 24 h.
- `kind: LOAN`, `type: CHEQUE_ESPECIAL`, `WITHOUT_AMORTIZATION_SYSTEM`, a 30-day limit contract with outstanding 0. The `kind` is `LOAN`, not the documented `UNARRANGED_ACCOUNT_OVERDRAFT`: filter on `type`, not `kind`, to tell an overdraft from a loan.

Fields populated on the personal loans beyond the documented set: `totalRemainingAmount`, `nextInstallmentAmount`, `payments.contractOutstandingBalanceUpdatedAt`, `hasInsuranceContracted`. `CET` and `interestRates[]` (both `NOMINAL` and `EFFECTIVE` entries, yearly, `PRE_FIXADO`) are present on all three; `CET` is `0` on the overdraft, so a zero CET means "not reported", not "free". `payments.releases[]` carries per-instalment `paidDate`/`paidAmount`.

Settled contracts (outstanding 0, all paid) are returned too, so the tool needs an `includeSettled` switch or a default that hides them.

## Investment transactions

54 positions, every call 200. Movements arrived for 26 of 27 CDBs (50 rows, `BUY` 20 / `SELL` 30) and the one fixed-income fund (5 `BUY`). **Every `EQUITY/STOCK` (20) and `TREASURY` (6) position returned an empty list**, on two different items. History reaches back to 2025-01.

On the rows that do arrive: `amount`, `netAmount`, `quantity`, `value`, `date`, `tradeDate`, `movementType` on all; `expenses` object on all, but only `incomeTax` (30) and `iof` (2) ever non-null; `description` always null; `indexerPercentage` on BUYs only. No `INTEREST`, `AMORTIZATION`, `TAX` or `TRANSFER` types seen.

Implication: "how much IR did I pay on redemptions" is answerable for CDBs. "How much did I put into stocks" is not, and the tool must say so per position rather than return a silent zero.

## Recurring payments

`403 {"error":"NOT_AUTHORIZED","message":"Please contact Pluggy's Support Team to enable access to this"}` on every item. Category enrichment is still on (3237 of 3244 rows categorized; by month, May–December 2026: 1593 of 1594, with a subcategory on 46–80%), so this is a separate entitlement. A local detector over the cache (same normalized description, same counterparty, ~monthly cadence, stable amount) is the only path that does not depend on Pluggy support.

## Identity

`document` + `documentType` on 5/5. 4/5 also return `addresses[]`, `birthDate`, `companiesCnpj[]` and `financialRelationships.accounts[]` (compe, branch, number, check digit, type). The fifth item (the stale one, see below) returns only name, document and email. Not worth exposing as a tool; worth reading internally so `self-transfer.ts` can match a PIX counterparty against the owner's own CPF and own account numbers deterministically.

## Merchant identity (ticket 04)

Across all 11 accounts and 3244 transactions since 2025-07: `merchant` present on **0** rows. ADR §12.1 measured 22.4% on 2026-07-26; it is gone now. The other two fields in ticket 04 survive: `descriptionRaw` on 3174 (97.8%, missing only on the stale item) and `creditCardMetadata.cardNumber` on 2109 of 2124 card rows. `paymentData` on 1065 rows (bank accounts).

## Incidental

One item's `lastUpdatedAt` is 2026-09-01 while reporting `status: UPDATED`, the same silent staleness the README warns about, now 3+ months old. `listSources` should probably flag an item whose last update is older than N days regardless of its status.

`GET /transactions` (v1) now returns `410 ENDPOINT_DEPRECATED`; the code already uses v2.
