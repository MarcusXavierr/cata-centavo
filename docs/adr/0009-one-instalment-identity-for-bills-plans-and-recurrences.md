---
status: accepted
date: 2026-12-14
decision-makers: Marcus Xavier
---

# One instalment identity for the bill summary, the plan list and recurring payments

## Context and Problem Statement

Three tools need to know which instalment purchases a card holds, and they used to answer that in two different ways. `listInstalmentPlans` groups rows into plans by purchase instant, then by counter sequence per merchant, and marks a run that restarts at 1 after completing as a `renewal`. `getBillSummary` had its own rule: inside the open cycle it grouped rows by raw `description | instalmentTotal` and dropped any row the "wrapped counter" heuristic flagged, meaning the same account and raw description had already completed a counter on an earlier date. ADR 0005 moved that heuristic into `src/core/instalment-wrap.ts` so the bill summary and `listRecurringPayments` could share it, and accepted its false positive: a second purchase from a merchant whose first purchase completed is treated as a wrap.

Two rules for one question drift. Issue #22 showed the bill summary implying nothing for a second purchase that `listInstalmentPlans` lists as owed, and merging two concurrent purchases that share a description. The question is which identity every consumer reads, and what the bill does with renewals.

This refines ADR 0005 (its Instalments bullet, which names `instalment-wrap.ts`, and the consequences about the shared wrap rule) and ADR 0001 §14.3 (how `getBillSummary` derives future instalments). It supersedes neither.

## Decision Drivers

* `committed` is a figure the user reads, so it must not move without a named cause (decision 22-Q4).
* The bill must not show a commitment the bank does not have. `docs/research/2026-07-26-phase-4-open-bill-derivation.md` checked against the bank app that a renewed annual fee implies nothing beyond its current row.
* About 90% of card rows carry no `purchaseDate`, so any rule has to work from counters alone when it must.
* `getBillSummary`'s output format stays the same: same keys, same meaning.

## Considered Options

* Plan identity everywhere: the bill counts from plan identity and excludes renewals, and recurring detection reads renewal segments
* Plan identity for the bill, wrap heuristic kept for recurring detection only
* Plan identity everywhere, renewals counted in the bill's implied figure
* Plan identity everywhere, with renewal refined by an amount or day-of-month check

## Decision Outcome

Chosen option: "Plan identity everywhere", because it is the only option that leaves one identity rule in the code without adding a commitment the bank does not show.

* `src/core/instalment-identity.ts` runs the grouping passes once (`identifyPlans`) and exposes `perpetualCounterRowIds`: the rows of a run that restarted at 1 after completing, plus the run it restarted from.
* `src/core/instalment-placement.ts` places those plans on billing cycles and resolves reversals. `listInstalmentPlans` and the bill summary both start there.
* `impliedInstalmentCents` (`src/core/instalment-commitment.ts`) skips renewal plans. For every other plan it counts the positions above the lowest active position on the open cycle, skips reversed positions, and uses each published row amount where there is one. `deriveBillCommitment` keeps `future = max(materialized, implied)`.
* `detectRecurringPayments` keeps an instalment row only when `perpetualCounterRowIds` holds it. `src/core/instalment-wrap.ts` is deleted.
* The "future cycle" predicate exists once, as `isFutureCycle` in `src/core/bill.ts`.

### Consequences

* Good, because there is one identity rule: the bill, the plan list and recurring detection cannot disagree about which purchases a card holds.
* Good, because a second purchase from a merchant whose earlier purchases completed is owed again whenever purchase instants separate the purchases, and two concurrent purchases with the same description are no longer merged.
* Good, because a reversed position no longer inflates the implied figure.
* Bad, because the residual false positive is now shared by all three consumers: a second purchase with no `purchaseDate` and only one cached instalment, starting at 1 right after the first completed, is read as a renewal. The bill implies nothing for it, the plan list marks it `renewal`, and recurring detection may count it.
* Bad, because recurring detection now needs the counter to restart exactly at 1 after reaching its total. The old "completed, then any later counter" case no longer counts.
* Bad, because the implied figure now sums published per-position amounts, so it can differ by cents from the old "highest amount × count".
* Neutral, because on the capture in the research note no user-visible figure moved. Materialized rows outweighed the implied figure on every card.

### Confirmation

* `tests/mcp/tools/bills.test.ts`: `getBillSummary` owes the second MERCADOLIVRE purchase of `tests/fixtures/repeated-plan-card.ts` with the payload's key set unchanged, and reads the same plans as `listInstalmentPlans` while counting only what the open bill implies.
* `tests/core/instalment-commitment.test.ts`: bulk posting, materialization, renewals, a restart above 1, reversals and the characterization test for the known false positive.
* `tests/core/bill-rows.test.ts`: one future-cycle answer for the bill and the plan list.
* `tests/core/recurring-payments.test.ts`: two STUDIO DESK purchases with their own purchase instants are not a recurrence, and the wrapped fee still is.
* `docs/research/2026-12-14-unified-instalment-commitment.md`: the per-card check on real data.

## Pros and Cons of the Options

### Plan identity everywhere, renewals excluded from implied

* Good, because there is one rule and three consumers.
* Good, because it matches the bank app for a renewed fee.
* Bad, because the counter-only false positive remains, shared by all three tools.

### Wrap heuristic kept for recurring detection only

* Good, because the diff is smaller and `listRecurringPayments` does not change at all.
* Bad, because two identity rules stay in the code and drift apart again.
* Bad, because the wrap false positive stays in one tool while the other two lose it.

### Renewals counted in the bill's implied figure

* Good, because AC4 holds even without purchase instants: no second purchase is ever zeroed.
* Bad, because it brings back a commitment that does not exist. A renewed annual fee would imply eleven more months the bank never shows.

### Renewal refined by an amount or day-of-month check

* Good, because it could separate some second purchases from true renewals.
* Bad, because it is a new heuristic with no evidence that the case occurs. The real cache shows none.
* Bad, because it would change `listInstalmentPlans` output as well.

## More Information

* ADR 0005, which this refines. Its wrap rule and that rule's false positive are replaced by plan identity's renewal segments.
* ADR 0001 §14.3, which this refines for how future instalments are derived.
* `docs/plans/2026-12-14-instalment-grouping-plan.md`: the implementation plan and the decisions table (22-Q1 to 22-Q4).
