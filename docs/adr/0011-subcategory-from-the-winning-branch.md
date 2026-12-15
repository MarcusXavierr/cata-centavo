---
status: accepted
date: 2026-12-15
decision-makers: Marcus Xavier
---

# Report the subcategory of the branch that decided the category, and accept any tree id as input (refines 0001 §12.3–§12.4 and 0002)

## Context and Problem Statement

Issue #44 asks the tools to answer "how much did I spend on delivery?" and "on Uber and 99?". Every read rolls a category up to one of Pluggy's 22 groups, so delivery disappears into Food and drinks next to restaurants, and ride-hailing into Transportation next to fuel. The detail is there to be read: Pluggy still categorizes every row each month and gives a subcategory on 46–80% of them, according to the probe the issue cites.

ADR-0001 §12.4 closed the vocabulary at 22 for corrections and filters, and §12.3 defined the derivation as a chain of branches (override, counterparty, Pluggy, snapshot, learned, MCC), each yielding a group. The only place the finer id survived was `c_leaf`: the Pluggy leaf, falling back to the harvested snapshot, read whichever branch won. That disconnect already caused a bug. `isSelfTransfer` excluded a row whose `c_leaf` was `05100000` (credit card payment), so a card bill payment the user had corrected to another category stayed out of `spent`. And nobody could correct anything to `05100000`, because corrections only took groups.

This record refines ADR-0001 §12.3–§12.4 and ADR-0002 and edits neither.

## Decision Drivers

* Totals by category must not move. Budgets (#45) and every existing answer are built on the 22.
* A subcategory must never contradict the category next to it: a row corrected to Transportation cannot still say "Food delivery".
* No new input when an existing one can carry the meaning.
* A subcategory total that is missing rows must say so, in a form #45 can reuse.
* `data.db` is never dropped and only moves forward, so no data migration for something a seed can express.

## Considered Options

* Subcategory from the winning branch, `categories` widened to the tree (chosen)
* Subcategory = the durable Pluggy leaf (`c_leaf`) whatever branch won
* Replace `category` with the finest id
* A new `subcategories` input next to `categories`
* An explicit `subcategory: null` on the wire
* Drop rows without a subcategory from `groupBy: "subcategory"`, or put them in one shared null bucket
* Report the lower bound as a count only, or as a `notice` string

## Decision Outcome

Chosen option: "Subcategory from the winning branch, `categories` widened to the tree", because it is the only option that keeps every category total identical while making the subcategory consistent with the category it sits under, and it fixes the card-bill bug as a side effect instead of a special case.

* Output. `category` stays one of the 22. Rows in `listTransactions` and `getTransactionDetails` gain `subcategory: { id, label: { pt, en } }`, the finest id the winning branch knows below the group. When the branch knows only the group, the key is absent: `prune()` drops it like any other null, with no exception.
* Derivation. Each branch now yields a group and a leaf. The first non-null group decides, as before, and the subcategory is that same branch's leaf when it sits below the group. A correction stored at any depth gets its group from a `category_rollup` table; one stored as a group maps to itself, so every existing override and rule keeps its meaning. The learned branch stays at group level. `c_leaf` stays as provenance in `getTransactionDetails.categoryId`.
* Input. The `categories` filter of `summarizeTransactions`, `listTransactions` and `compareSpending` accepts any of the 130 tree ids and matches the id plus its descendants, through a `category_ancestors` closure table, in SQL, ahead of `LIMIT`. `setCategory` and `setCounterpartyCategory` accept any tree id.
* Exclusion. A row is a self transfer when its category is `04000000` or its resolved subcategory is `04010000`, `04020000`, `04030000` or `05100000`. A card bill payment corrected to another category counts as spending again; a row or a counterparty corrected to `05100000` is excluded.
* Grouping. `groupBy: "subcategory"` keys on the subcategory, or on the group id for rows without one, labelled "<group> (sem subcategoria)". The buckets add up to `spent`.
* Lower bound. When a request filters by an id below a group or groups by subcategory, `summarizeTransactions` and each `compareSpending` period report `withoutSubcategory: [{ category, label, count, spent }]`, and `listTransactions` the same without `spent`. An empty list means nothing is missing. The computation is a pure core function, `src/core/subcategory-coverage.ts`.
* Storage. The tree's ids, labels and closure ship as code (`src/core/taxonomy-tree.ts`) and are seeded into `cache.db` by a migration. No `data.db` migration: the correction columns were already free text.

### Consequences

* Good, because delivery and ride-hailing are answerable in one call, by filter or by grouping.
* Good, because a correction means what the user said: a row corrected to a group has no subcategory, and the stale Pluggy leaf cannot leak back.
* Good, because the card-bill bug is fixed by the same rule, with no special case in `isSelfTransfer`.
* Good, because category totals are unchanged for every uncorrected row and every existing correction.
* Bad, because the wire now has two `label` shapes: a Portuguese string on groups and `{ pt, en }` on `subcategory`.
* Bad, because the derivation runs more correlated subqueries per row (a group and a leaf for each correction branch).
* Bad, because a correction to `05100000` now hides spending, and a manual counterparty rule over a bank's bill-payment document stops excluding those rows unless the rule itself is `05100000`.
* Bad, because the learned branch stays at group depth, so once the enrichment stops a learned row has no subcategory.
* Bad, because an older binary reading a `data.db` that holds a correction below a group would throw when labelling it. Accepted: `data.db` only moves forward.
* Bad, because no tool lists the taxonomy, so an agent discovers subcategory ids through `groupBy: "subcategory"` or row output.
* Neutral, because the cache column `category_id` keeps its name.

### Confirmation

* `tests/mcp/subcategories.test.ts` drives the assembled server: an Uber ride's `subcategory` in both languages, totals by category equal to a hard-coded list that was green before the change, the filters at both depths, `groupBy: "subcategory"` adding up to `spent`, and `withoutSubcategory` in all three tools.
* `tests/storage/subcategories.test.ts` corrects rows at group and subcategory depth through the real writer on real SQLite files, survives a cache rebuild, and proves the exclusion follows the resolved subcategory in both directions.
* `tests/storage/tier-change.test.ts` proves a card ride-hailing charge with no Pluggy category and no snapshot resolves to `19010000` through the MCC table.
* `tests/core/category-source.test.ts` pins the subcategory to the winning branch.

## Pros and Cons of the Options

### Subcategory from the winning branch, `categories` widened to the tree

* Good, because the subcategory can never contradict the category.
* Good, because one array (`BRANCHES`) still generates both the SQL and the JavaScript resolution.
* Bad, because every correction branch needs a second subquery.

### Subcategory = the durable Pluggy leaf (`c_leaf`) whatever branch won

* Good, because it needs no SQL change at all: the column already exists.
* Bad, because a row corrected to Transportation would still say "Food delivery".
* Bad, because the card-bill bug stays.

### Replace `category` with the finest id

* Good, because there is one field instead of two.
* Bad, because every aggregate, filter and the learned map lose the 22-group invariant, and totals by category change.

### A new `subcategories` input next to `categories`

* Good, because there is no ambiguity about depth.
* Bad, because it is two inputs for one concept, and their combination needs its own validation.

### An explicit `subcategory: null` on the wire

* Good, because it is literal to the acceptance criteria, and an agent can tell "no subcategory" from "field not supported".
* Bad, because it is the first exception to `prune()`, a rule every other tool follows.

### Drop rows without a subcategory from `groupBy: "subcategory"`, or put them in one shared null bucket

* Good, because the list is shorter.
* Bad, because dropping them means the groups no longer add up to `spent`, and a shared bucket mixes parents, so the agent cannot tell which group lacks detail.

### Report the lower bound as a count only, or as a `notice` string

* Good, because the payload is smaller, and a count is what the issue's wording literally asks for.
* Bad, because the agent cannot size the gap in money, and a string is something #45 cannot reuse.

## More Information

* Issue #44 and its plan, `docs/plans/2026-12-15-pluggy-subcategories-plan.md`.
* ADR-0012 records how the MCC table reaches a subcategory.
* Revisit when the learned branch should reach subcategory depth, or if a tool that lists the taxonomy becomes worth its token cost.
