---
status: accepted
date: 2026-12-13
decision-makers: Marcus Xavier
---

# Detect recurring payments locally from the cache instead of Pluggy's recurring-payments endpoint

## Context and Problem Statement

Issue #30 asks for a `listRecurringPayments` tool that answers "which subscriptions do I pay?" and "did Spotify go up?". Pluggy offers `POST enrichment-api/recurring-payments` for this, but a probe on 2026-12-13 got `403 NOT_AUTHORIZED` on all five connections. The enrichment block is already treated as something that can disappear (ADR-0001 §12.1). So the question is where recurrences come from, and what rules decide that a set of cached rows is one.

This refines ADR-0001 §14.2 (read tools for transactions), which gets one more tool, and applies §11 (read-through cache, no sync of our own) and §6 (pure `src/core/`) to it. It supersedes nothing in ADR-0001.

## Decision Drivers

* The tool has to work on the plan the user actually has, where the Pluggy endpoint answers 403.
* `src/core/` stays pure (ADR-0001 §6): the detector takes `DerivedTransaction[]` and nothing else.
* The ticket's acceptance criteria are about stable amounts and a price increase, not about variable bills.
* There is no real `cache.db` on the development machine, so every threshold has to be explainable without calibration data (CLAUDE.md, "No defensive code").
* A monthly charge must not be reported twice, once as itself and again as the card bill payment that settles it.

## Considered Options

* Detect locally over the cache, exact repeating amounts only, with fixed cadence bands
* Call Pluggy's `enrichment-api/recurring-payments`
* Detect locally with a second "variable" class (amounts within ±X% of the median)
* Detect locally on any regular cadence, ignoring the amount

## Decision Outcome

Chosen option: "Detect locally over the cache, exact repeating amounts only, with fixed cadence bands", because it is the only option that works on the user's plan and that can be explained without data to tune it against.

The rules, implemented in `src/core/recurring-payments.ts` and `src/core/recurring-cadence.ts`:

* Source. `reader.load` runs as in every other tool, then `reader.query` reads the whole cache up to today. The tool makes no Pluggy call of its own: no recurring-payments endpoint and no `getBills`.
* Grouping. Key is `document ?? descriptionNorm`, split by direction (debit or credit) and by currency.
* Stability. Runs of one charge at an amount are dropped as one-offs. A price change counts once the new amount has repeated, and is then reported with `previousAmount`.
* Cadence. The last gap picks the band, inclusive: weekly 6–8 days with at least 4 charges, monthly 25–35 days with at least 3, yearly 350–380 days with at least 2. The chain reaches back while every gap stays in that band.
* Activity. A recurrence is active while its last charge is at most about 1.5 times the cadence (10, 45 or 547 days) behind its connection's `dataThrough`, not behind today, so a connection whose feed is late does not make everything look cancelled. Inactive ones are hidden unless `includeInactive` is set.
* Instalments are not recurrences, except a counter that restarted after completing (the ANUIDADE DIFERENCIADA case, 1/12..12/12 and then 1/12 again), which is a perpetual fee in disguise and counts. The wrap rule moved out of `bill-rows.ts` into `src/core/instalment-wrap.ts` so the bill summary and this tool share it.
* Transfers between the user's own accounts and card bill payments are excluded with `isSelfTransfer`, the same rule `summarizeTransactions` uses.
* An unavailable connection degrades to a partial answer with `unavailable` and `notice`, as in `listInstalmentPlans`.

### Consequences

* Good, because the tool works on any Pluggy plan and keeps working if more of the enrichment block goes away.
* Good, because each rule is a small pure function with table tests, so mutation testing can check each threshold on its own.
* Good, because "did it go up?" has a precise answer: both amounts, from runs that each repeated.
* Good, because the wrap rule now lives in one place, so the bill summary and this tool cannot drift apart on it.
* Bad, because bills that vary every month (electricity, water, phone) and a salary that moves are never listed. The tool description and the README say so.
* Bad, because a price increase shows up one cycle late: a single charge at the new price is treated as a one-off until it repeats.
* Bad, because card rows have no `document`, so a merchant that changes its card descriptor splits into two recurrences.
* Bad, because the wrap rule's false positive is shared now: two separate instalment purchases with the same raw description, the second starting after the first completed, count as one wrapped counter and can show up as a recurrence.
* Bad, because the annual fee appears in two tools, as two plans with `renewal` in `listInstalmentPlans` and as a monthly recurrence here.
* Bad, because a recurring transfer to the user's own investment account disappears along with other self-transfers, even though the user may think of it as a fixed monthly commitment.
* Neutral, because the read-through in `reader.load` still contacts Pluggy for accounts and changed transactions. "No Pluggy call" means no call specific to this feature, not offline operation.

### Confirmation

* `tests/mcp/server.test.ts` calls the tool through the assembled server and asserts that the fake bank saw only account and transaction requests, with no `bills:` call.
* `tests/mcp/tools/recurring-payments.test.ts` covers the price increase, the instalment, one-off, self-transfer and wrapped-fee exclusions, the activity filter, the unavailable connection and each input.
* `tests/core/recurring-payments.test.ts` holds the band, minimum-count and staleness edges as table tests. `npm run mutation` covers `src/core/**`.
* `tests/core/bill-rows.test.ts` passing unchanged shows the wrap extraction did not move the bill summary.

## Pros and Cons of the Options

### Detect locally over the cache, exact repeating amounts only, with fixed cadence bands

* Good, because it works on the plan the user has and needs no new storage method.
* Good, because "the same amount repeated at a regular interval" is a rule a user can check against their statement.
* Neutral, because the bands and minimums are round numbers chosen by reasoning, not fitted to data.
* Bad, because variable bills are out of scope by construction.

### Call Pluggy's `enrichment-api/recurring-payments`

* Good, because Pluggy sees more data than one cache and may already handle variable bills and descriptor changes.
* Good, because there would be no detector of our own to maintain.
* Bad, because it answers `403 NOT_AUTHORIZED` on every connection this project has, so it would ship as a tool that always fails.
* Bad, because it belongs to the enrichment block, which ADR-0001 §12.1 already treats as something that can vanish.

### Detect locally with a second "variable" class (amounts within ±X% of the median)

* Good, because it also covers utilities and a salary that varies, which is a large part of what people mean by "fixed bills".
* Bad, because the tolerance would be a guess: there is no real data on this machine to calibrate ±X% against.
* Bad, because "did it go up?" loses its meaning for a series that moves every month, and it needs a second set of tests and wire fields.

### Detect locally on any regular cadence, ignoring the amount

* Good, because it is the simplest rule and finds the most series.
* Bad, because weekly groceries and frequent delivery orders become "subscriptions".
* Bad, because "the latest amount differs from the typical one" stops meaning anything when every charge differs.

## More Information

* Issue #30 and the approved plan, `docs/plans/2026-12-13-recurring-payments-plan.md`.
* The 2026-12-13 endpoint probe (not committed): the 403 on the recurring-payments endpoint, and `merchant` missing on every row, which is why the key cannot be the merchant.
* `docs/plans/2026-07-26-phase-4-credit-cards-design.md` and `tests/fixtures/annual-fee-card.ts`: the wrapped annual-fee counter.
* Revisit if Pluggy grants access to the recurring-payments endpoint, or if real data shows variable bills are what users ask about most. The variable class is the natural follow-up.
