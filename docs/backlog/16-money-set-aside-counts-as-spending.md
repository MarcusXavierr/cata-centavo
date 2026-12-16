# [BE] Money put in a caixinha or investment counts as spending, and taking it out counts as income

**Type:** Bug
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#50](https://github.com/MarcusXavierr/cata-centavo/issues/50)
**Status:** created
**Size:** 2 days
**Related:** [#43](https://github.com/MarcusXavierr/cata-centavo/issues/43) (card bill payments; independent, but both change `classify`)

## Goal

Stop counting money the user keeps as spending. Investment contributions and savings-pot deposits leave `spent`, and withdrawals leave `received`. Both tools report them in a separate `saved` figure, so the agent can still say how much was set aside.

## Context

"How much did I spend in November?" currently answers R$ 26.0k, of which R$ 10.8k is a single `APLICACAO RDB`: money moved into a Nubank caixinha. Over December 2025 to November 2026, the Investimentos category (`03000000`) accounts for R$ 113k of the R$ 299k reported as `spent`. That is R$ 87k of RDB contributions plus about R$ 25k of PIX transfers to buy dollars and invest abroad (Arko Network, SBCT Tech Solutions, Banco Topázio). The matching `RESGATE RDB` rows land in `received`, R$ 11.9k in November alone. Mercado Pago savings pots do the same: `DINHEIRO RESERVADO <pot>` added R$ 15.5k to `spent` and `DINHEIRO RETIRADO <pot>` added R$ 2.1k to `received`. Pluggy files those as Transfers with subcategory `05060000` (Transfer - Internal), so the category alone doesn't identify them. An agent reading these totals reports the user's savings as spending, which is the opposite of what happened.

All of this goes through `classify` in `src/core/aggregate.ts`, the one place that decides whether a row is spent, received or excluded ([ADR-0002](../adr/0002-transaction-grouping-axes.md)). `compareSpending` reuses that rule ([ADR-0006](../adr/0006-compare-spending-between-periods.md)), so fixing it once fixes both tools. This is the cash side of the checking account; `listInvestmentTransactions` covers movements inside investment accounts and doesn't change.

## What needs to happen

- Add a fourth outcome to `classify`, next to spent, received and excluded: **saved**. A row is saved when its resolved category is Investimentos (`03000000`), unless its subcategory is `03060000` (interest and dividends), or when it is a Mercado Pago savings-pot deposit or withdrawal. Because the rule reads the resolved category, a manual correction moves a row in or out.
- Report it beside `spent` and `received`, in `summarizeTransactions` and in each period of `compareSpending`. Every group carries it too, so the groups still add up. Shape, in the repo's decimal-string convention: `"saved": { "deposited": "10800.00", "withdrawn": "11871.01", "net": "-1071.01" }`. Tell the agent in both tool descriptions that `saved` is money the user kept, not spending.
- Write two ADRs. One (accepted) records the rule. The other (status `proposed`) records that interest and dividends still count as income, the alternative of moving them into `saved`, and that the choice is still open.

## Acceptance criteria

* For November 2026, `spent` no longer includes the R$ 10,800.00 `APLICACAO RDB`, `received` no longer includes the R$ 11,871.01 of `RESGATE RDB`, and `saved` shows both.
* The Arko Network, SBCT and Banco Topázio PIX transfers and the Mercado Pago `DINHEIRO RESERVADO`/`DINHEIRO RETIRADO` rows are in `saved`, while a PIX to another Mercado Pago user (`05060000`, no pot) still counts as spending.
* Dividends (`03060000`) still count in `received`.
* `compareSpending` still equals two `summarizeTransactions` calls, `saved` included, and a row corrected out of Investimentos counts as spending again.
