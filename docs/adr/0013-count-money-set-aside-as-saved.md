---
status: accepted
date: 2026-12-16
decision-makers: Marcus Xavier
---

# Count money set aside as saved, apart from spending and income (refines 0002 and 0006)

## Context and Problem Statement

Issue #50: asked how much was spent in a month, the tools answered with a figure whose largest "expense" was an investment contribution. Over a year, money put into investments made up a large share of `spent`, and redemptions inflated `received` by about as much. Savings pots (Mercado Pago's caixinhas, `DINHEIRO RESERVADO` and `DINHEIRO RETIRADO`) did the same thing on a smaller scale: each deposit counted as spending and each withdrawal as income. The agent reported savings as spending.

`classify` in `core/aggregate.ts` is the one place that decides whether a row is spending, income or neither (ADR-0002), and `compareSpending` reuses it through `groupRows` and compares spending only (ADR-0006). Both records stand. This one adds a fourth outcome to the rule they rely on and edits neither.

## Decision Drivers

* `classify` stays the only place the rule lives (ADR-0002), so every tool, every `groupBy` and both `cardsBy` modes agree.
* `compareSpending` must still equal two `summarizeTransactions` calls (ADR-0006).
* A correction the user makes always wins, in both directions.
* Nothing is recognised by one bank's description text.
* The agent must still be able to say how much was set aside.

## Considered Options

* Saved by Investimentos category or by Pluggy's savings-pot operation code, pot before own transfer unless corrected by hand (chosen)
* Recognise pots by description prefix (`DINHEIRO RESERVADO` / `DINHEIRO RETIRADO`)
* Recognise pots by the operation code or the description prefix
* Pots count as saved only when they are not an own transfer
* Pots always count as saved, ignoring corrections
* Exclude money set aside like an own transfer, with no `saved` figure
* `saved` always present, `"0.00"` when nothing was set aside
* `savedA` and `savedB` on each `compareSpending` group

## Decision Outcome

Chosen option: saved by category or by operation code, in this order. `classify` returns, first match wins:

1. `upcoming` for a row dated after today;
2. `saved` for a savings-pot row (Pluggy `operationType` is `TRANSFERENCIA_SALDO_RESERVADO`, matched exactly) unless its category came from a manual correction (`override` or `counterparty`);
3. `excluded` for an own transfer or a card bill payment, as before;
4. `saved` for a row whose resolved category is Investimentos (`03000000`) and whose resolved subcategory is not interest and dividends (`03060000`);
5. `spent`, `received` or `zero` by sign, as before.

The order lives in a `RULES` array in `aggregate.ts`, and the array order is the decision. A pot withdrawal Pluggy files as an own transfer, or that the owner-CPF branch (ADR-0008) resolves to `04000000`, still lands in `saved.withdrawn`. A pot row the user corrected is decided by the corrected category through steps 3 to 5, so a correction can take it out of `saved` or put it in.

The operation code comes from the wire. `operationType` is now part of the validated transaction shape, mapped verbatim onto `Transaction`, and stored in a new `cache.db` column `operation_type`. The CACHE migration moved to `to: 6`, so every cache is dropped and refetched once, which is how rows already cached get the code.

`summarizeTransactions` reports `saved: { deposited, withdrawn, net }` at the top level and in every group, "Outros" included, with `deposited` and `withdrawn` as magnitudes and `net` as deposited minus withdrawn. `compareSpending` reports it in each period. The field is omitted when both amounts are zero, like `upcoming`. In `compareSpending`, the groups, `change` and `changePercent` stay spending only.

### Consequences

* Good, because answers about spending stop counting money the user kept, and withdrawals stop inflating income.
* Good, because the rule sits in `classify`, so every tool, every `groupBy` and both `cardsBy` modes count it the same way, and the groups still add up to the totals.
* Good, because a correction still moves a row in or out of `saved`, for investments and pots alike.
* Good, because a pot is recognised by a code Open Finance defines, not by wording one bank might change.
* Bad, because upgrading drops `cache.db` and refetches everything from Pluggy once, which is slow and rate-limited on the first call.
* Bad, because a pot is only recognised when the bank sends the code. Today one bank does. Another bank's pot that arrives as an ordinary transfer still counts as spending until the user corrects it.
* Bad, because the Investimentos rule trusts the resolved category: a payment Pluggy misfiles under `03` silently leaves `spent` until someone corrects it.
* Bad, because `03050000` (margin) and `03070000` (pension) count as saved, which is debatable for margin.
* Bad, because a card row filed under `03` counts as saved too.
* Bad, because `classify` now has a rule that runs before the own-transfer exclusion, so moving an entry in `RULES` changes behaviour. A comment on the array says so, and the tests pin the order.
* Neutral, because `subcategoryGaps` follows on its own: it reads `spent`, and a saved row spends nothing.

### Confirmation

The acceptance tests for #50 pin each step of the order, the correction cases, the `saved` shape and when it is omitted, and an end-to-end run through the MCP server. The existing check that `compareSpending` equals two `summarizeTransactions` calls, in both `cardsBy` modes, now compares `saved` too.

## Pros and Cons of the Options

### Saved by category or operation code, pot before own transfer unless corrected

* Good, because every pot movement shows up in `saved`, including the withdrawal the owner-CPF branch files as an own transfer.
* Good, because corrections keep working.
* Bad, because it needs a new wire field, a cache column and a cache rebuild.

### Pots by description prefix

* Good, because it needs no migration and no change under `src/pluggy`.
* Bad, because it is tied to one bank's wording and breaks silently if that wording changes.
* Bad, because it never covers another bank's pots. Rejected by Marcus as a hack.

### Operation code or description prefix

* Good, because it covers both signals.
* Bad, because it costs everything the code does and keeps the prefix hack anyway.

### Pots only when not an own transfer

* Good, because there is less special casing in `classify`.
* Bad, because `saved.withdrawn` understates real withdrawals: the pot withdrawal Pluggy files as `04000000` disappears.

### Pots always saved, ignoring corrections

* Good, because it is the simplest rule.
* Bad, because a correction would have no effect, which contradicts "a correction moves a row in or out".

### Exclude set-aside money with no `saved` figure

* Good, because it is the smallest change: one more exclusion.
* Bad, because the agent can no longer say how much was saved.

### `saved` always present

* Good, because the agent always sees the field.
* Bad, because it adds noise to every group, and breaks the equality checks between periods that rely on absent fields.

### `savedA` and `savedB` per compare group

* Good, because it shows where the saving went.
* Bad, because it complicates the join, the ordering and "Outros", and turns a spending comparison into something else.

## More Information

Interest and dividends (`03060000`) stay in `received`. Whether they should move is an open question, recorded in ADR-0014. The card bill payment match planned for #43 adds its rule to the same `RULES` array and reuses `isManualCategory` from `core/category-source.ts`.
