# Backlog: new tools after the December 2026 review

**Source:** [new-endpoints probe](../research/2026-12-13-new-endpoints-probe.md) and the tool review that prompted it
**Tracker:** GitHub Issues (`MarcusXavierr/cata-centavo`, label `enhancement`, no milestone, same as the existing backlog issues)
**Total tickets:** 8 issues + 1 update to the merchant-identity ticket

Precedent followed: the existing `docs/backlog/` files (Type / Priority / Tracker / Size header, Context, Where to look, What needs to happen, Acceptance criteria), one issue per file. Deviation: a few closely related tools share one issue with a checklist of parts (one PR per part).

## Suggested sequencing

```
recurring payments (next) ──┐
getLoans ───────────────────┴──> planning tools (forecast needs both)
search + grouping ──┬──> compareSpending
                    └──> subcategories ──> budgets
investment history    data hygiene     (independent)
```

## Summary

| # | Summary | Parts | Priority | Status |
|---|---------|-------|----------|--------|
| 05 | [BE] Add text search and flexible grouping to listTransactions and getTransactions | 1 PR | High | [#26](https://github.com/MarcusXavierr/cata-centavo/issues/26) |
| 06 | [BE] Add a compareSpending tool that explains what changed between two periods | 1 | Medium | [#27](https://github.com/MarcusXavierr/cata-centavo/issues/27) |
| 07 | [BE] Add a getLoans tool that lists personal loans, financing and overdraft contracts | 1 | High | [#28](https://github.com/MarcusXavierr/cata-centavo/issues/28) |
| 08 | [BE] Add a listInvestmentTransactions tool for contributions, redemptions and tax withheld | 1 | Medium | [#29](https://github.com/MarcusXavierr/cata-centavo/issues/29) |
| 09 | [BE] Add a listRecurringPayments tool that detects subscriptions and fixed bills from the cache | 1 | High | [#30](https://github.com/MarcusXavierr/cata-centavo/issues/30) |
| 10 | [BE] Add planning tools: cash-flow forecast and cash-vs-instalments | 2 | Low | backlog only, no issue |
| 11 | [BE] Recognise self-transfers from identity data and flag connections that stopped syncing | 2 | Medium | [#31](https://github.com/MarcusXavierr/cata-centavo/issues/31) |
| 12 | [BE] Report and filter by Pluggy's subcategories, and let corrections and the MCC fallback set them too | 1 | High | [#44](https://github.com/MarcusXavierr/cata-centavo/issues/44) |
| 13 | [BE] Add setBudget, listBudgets, deleteBudget and getBudgetStatus tools for monthly spending limits | 1 | Medium | [#45](https://github.com/MarcusXavierr/cata-centavo/issues/45) |
| 04 | Update: merchant identity is now absent on 100% of rows; the ticket shrinks to `descriptionRaw` + `cardNumber` | — | Medium | [#23](https://github.com/MarcusXavierr/cata-centavo/issues/23) |

## Not ticketed

* Pluggy recurring-payments, behavior-analysis and Insights `/book`: 403 or out of scope for a single-user server.
* A generic calculator tool: totals belong in the domain tools; only financial math (the cash-vs-instalments ticket) earns a tool.
* Loan early-payoff simulation: revisit once `getLoans` ships and the payoff fields are seen on a longer contract.
