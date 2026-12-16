# Backlog: new tools after the December 2026 review

**Source:** [new-endpoints probe](../research/2026-12-13-new-endpoints-probe.md) and the tool review that prompted it
**Tracker:** GitHub Issues (`MarcusXavierr/cata-centavo`, label `enhancement`, no milestone, same as the existing backlog issues)
**Total tickets:** 10 issues + 2 updates (merchant identity, card bill payments)

Precedent followed: the existing `docs/backlog/` files (Type / Priority / Tracker / Size header, Context, Where to look, What needs to happen, Acceptance criteria), one issue per file. Deviation: a few closely related tools share one issue with a checklist of parts (one PR per part).

## Suggested sequencing

```
recurring payments (next) ──┐
getLoans ───────────────────┴──> planning tools (forecast needs both)
search + grouping ──┬──> compareSpending
                    └──> subcategories ──> match + preview ──> spending groups
investment history    data hygiene     (independent)
card bill payments    money set aside  (independent of each other; both change classify)
```

## Summary

| # | Summary | Parts | Priority | Status |
|---|---------|-------|----------|--------|
| 05 | [BE] Add text search and flexible grouping to listTransactions and getTransactions | 1 PR | High | [#26](https://github.com/MarcusXavierr/cata-centavo/issues/26) (done) |
| 06 | [BE] Add a compareSpending tool that explains what changed between two periods | 1 | Medium | [#27](https://github.com/MarcusXavierr/cata-centavo/issues/27) (done) |
| 07 | [BE] Add a getLoans tool that lists personal loans, financing and overdraft contracts | 1 | High | [#28](https://github.com/MarcusXavierr/cata-centavo/issues/28) (done) |
| 08 | [BE] Add a listInvestmentTransactions tool for contributions, redemptions and tax withheld | 1 | Medium | [#29](https://github.com/MarcusXavierr/cata-centavo/issues/29) (done) |
| 09 | [BE] Add a listRecurringPayments tool that detects subscriptions and fixed bills from the cache | 1 | High | [#30](https://github.com/MarcusXavierr/cata-centavo/issues/30) (done) |
| 10 | [BE] Add planning tools: cash-flow forecast and cash-vs-instalments | 2 | Low | backlog only, no issue |
| 11 | [BE] Recognise self-transfers from identity data and flag connections that stopped syncing | 2 | Medium | [#31](https://github.com/MarcusXavierr/cata-centavo/issues/31) (done) |
| 12 | [BE] Report and filter by Pluggy's subcategories, and let corrections and the MCC fallback set them too | 1 | High | [#44](https://github.com/MarcusXavierr/cata-centavo/issues/44) (done) |
| 13 | [BE] Add spending groups: saved matches with an optional monthly limit, a status check for all of them, and server instructions | 1 | High | [#45](https://github.com/MarcusXavierr/cata-centavo/issues/45) |
| 14 | [BE] Add a structured `match` filter to the transaction tools and a previewSpendingGroup tool to check it | 1 | High | [#48](https://github.com/MarcusXavierr/cata-centavo/issues/48) |
| 15 | Update: [BE] Paying a card bill from a checking account counts as spending, on top of the card purchases (Mercado Pago reserves move to the next ticket) | 1 | High | [#43](https://github.com/MarcusXavierr/cata-centavo/issues/43) |
| 16 | [BE] Money put in a caixinha or investment counts as spending, and taking it out counts as income | 1 | High | [#50](https://github.com/MarcusXavierr/cata-centavo/issues/50) |
| 04 | Update: merchant identity is now absent on 100% of rows; the ticket shrinks to `descriptionRaw` + `cardNumber` | — | Medium | [#23](https://github.com/MarcusXavierr/cata-centavo/issues/23) |

## Not ticketed

* Pluggy recurring-payments, behavior-analysis and Insights `/book`: 403 or out of scope for a single-user server.
* A generic calculator tool: totals belong in the domain tools; only financial math (the cash-vs-instalments ticket) earns a tool.
* Loan early-payoff simulation: revisit once `getLoans` ships and the payoff fields are seen on a longer contract.
