# [BE] Report and filter by Pluggy's subcategories, and let corrections and the MCC fallback set them too

**Type:** Story
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#44](https://github.com/MarcusXavierr/cata-centavo/issues/44)
**Status:** created
**Size:** 3–4 days
**Depends on:** [#26](https://github.com/MarcusXavierr/cata-centavo/issues/26) (only for the `groupBy: "subcategory"` part)

## Goal

Let an agent answer "how much did I spend on delivery?" or "on Uber and 99?" by exposing the subcategory Pluggy already sends (Food delivery, Taxi and ride-hailing, Video streaming) instead of only the 22 top-level groups.

## Context

Every read rolls the category up to one of 22 groups, so delivery is lost inside "Food and drinks" next to restaurants and bakeries, and ride-hailing inside "Transportation" next to fuel and parking. The detail is not missing, it is discarded: Pluggy still categorizes 100% of rows each month and gives a subcategory on 46–80% of them ([probe](../research/2026-12-13-new-endpoints-probe.md); the [recon](../research/2026-07-26-phase-0-5-recon.md) expected enrichment to stop and it has not). The finest category is already durable, too: `c_leaf` in `src/storage/category-sql.ts` reads Pluggy and falls back to the harvested snapshot, but today only the card-bill exclusion uses it. Budgets per subcategory depend on this ticket.

## What needs to happen

- **Two fields, one contract.** `category` stays one of the 22 groups, unchanged. A new `subcategory` (`{ id, label }`, or `null`) carries the most specific id below that group, at whatever depth the tree has. The subcategory comes from the same branch that decided the category: a manual correction to a group without a subcategory yields `null`, never the stale Pluggy leaf from another group.
- **Labels as code.** Ship the 130 English and Portuguese labels from `GET /categories` next to the ids already in `src/core/taxonomy-tree.ts`, as the 22 groups are, so no read calls Pluggy.
- **Filter on any id.** The existing `categories` input of `getTransactions` and `listTransactions` accepts any id in the tree and matches the id and its descendants: `19000000` is the whole group, `19010000` only ride-hailing. No new parameter.
- **Corrections and fallbacks at subcategory depth.** `setCategory` and `setCounterpartyCategory` accept any id in the tree. The MCC table (`src/core/mcc.ts`) is re-derived to map to the most specific category the evidence supports (e.g. MCC 4121 to ride-hailing), so a subcategory survives if Pluggy stops categorizing. The card-bill exclusion in `src/core/self-transfer.ts` follows the resolved subcategory, so a correction to "credit card payment" is excluded like Pluggy's own.
- **Say when a subcategory total is a lower bound.** When filtering or grouping by a subcategory, report how many rows of the parent group have no subcategory in the range, so "R$ 210 on delivery" never hides 30 food rows Pluggy left at the group level.
- **Group by subcategory.** Add `subcategory` to the `groupBy` values from [#26](https://github.com/MarcusXavierr/cata-centavo/issues/26).

The cache column `category_id` keeps its name.

## Acceptance criteria

* An Uber ride shows `category` Transportation and `subcategory` Taxi and ride-hailing, with the label in both languages; totals by `category` are identical to today's.
* Filtering `19010000` returns only ride-hailing rows; filtering `19000000` returns the whole group, ride-hailing included.
* Correcting a delivery row to the Transportation group shows `subcategory: null`; correcting it to `19010000` shows ride-hailing, and both survive a cache rebuild.
* With every Pluggy category nulled (the existing tier-change replay), a card ride-hailing charge still resolves to the ride-hailing subcategory through the MCC table, and a subcategory filter reports the parent's rows without a subcategory.
