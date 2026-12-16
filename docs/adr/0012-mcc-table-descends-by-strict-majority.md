---
status: accepted
date: 2026-12-15
decision-makers: Marcus Xavier
---

# Let the MCC table descend to a subcategory only on a strict majority, keeping each code's group (refines 0001 §12.2's MCC amendment)

## Context and Problem Statement

The MCC table in `src/core/mcc.ts` maps a card transaction's merchant category code to one of the 22 groups. It is the last branch of the derivation, and the only categorization left on a card row once the transaction enrichment stops (ADR-0001 §12.1–§12.2). Each code's group was picked by plurality from one wallet's evidence in July.

ADR-0011 reports a subcategory next to the group, taken from the branch that decided it. For the MCC branch to give one, each code needs a rule for when its evidence is clear enough to name a child of its group. MCC 4121 is the easy case, every sample is ride-hailing. Others are mixed: 5814 (fast food) splits between eating out and food delivery, and 5968 is all over the place.

## Decision Drivers

* Category totals must not move. Changing a code's group changes totals for every row that falls through to it.
* A wrong subcategory is worse than none. Budgets per subcategory (#45) would count it against the wrong limit, and the lower-bound report (ADR-0011) already covers rows that have none.
* The rule has to be reproducible from committed evidence, with no personal data in the repository.

## Considered Options

* Strict majority per level, group unchanged (chosen)
* Unanimous only
* Plurality, the same rule that picked the groups
* Re-derive the group as well

## Decision Outcome

Chosen option: "Strict majority per level, group unchanged", because it descends wherever the evidence clearly agrees and stays at the group wherever it does not, without moving any category total.

The rule, `descendByMajority` in `src/core/mcc.ts`: count only the code's samples whose Pluggy category rolls up to the code's group. Starting at the group, step to a child when that child's subtree holds more than half of the samples counted at the current level, and repeat below it. Stop where no child has a strict majority. A tie, or exactly half, is not a majority. The table records the chosen `subcategory` and `subcategoryAgreeing`, the samples under it.

The evidence comes from `scripts/probe-mcc-category-pairs.mjs`, which counts only (MCC, category id) pairs and keeps nothing else. The counts are committed as `docs/research/2026-12-15-mcc-category-pairs.json`. 38 of the 87 codes descend, 4121 among them (to `19010000`, 283 of 283 samples).

### Consequences

* Good, because every category total is identical to what it was.
* Good, because a code with mixed evidence stays at its group instead of guessing.
* Good, because a test re-derives every row from the committed counts, so the table cannot drift from its evidence unnoticed.
* Bad, because it is still one wallet's evidence, now split finer, so each decision rests on fewer samples than the group did.
* Bad, because a narrow majority still decides. 5814 goes to eating out on 67 of its 124 samples in the group, though 57 of them were delivery, so a delivery charge that only the MCC can categorize is called eating out.
* Bad, because a code can descend into an exclusion leaf. 6010 descends to `05100000` (credit card payment), so after the enrichment stops a card row that resolves through it leaves `spent`. It matches what Pluggy itself said about those rows, and the research note lists it.
* Bad, because codes the probe saw that the table never had are not added. Adding them would move category totals, so it needs its own re-derivation of the groups.
* Neutral, because `subcategoryAgreeing` counts a later run than `agreeing`, so it can be the larger of the two.

### Confirmation

`tests/core/mcc.test.ts` table-tests `descendByMajority` (unanimous, tie, exactly half, rows left at the group, three levels, a walk that stops at an intermediate id, pairs from another group) and asserts that every `MCC_CATEGORIES` entry equals the rule applied to the committed counts, and that every subcategory rolls up to its row's group. `tests/storage/tier-change.test.ts` proves 4121 gives ride-hailing once Pluggy goes quiet.

## Pros and Cons of the Options

### Strict majority per level, group unchanged

* Good, because it balances coverage against wrong answers with one rule that is easy to state.
* Bad, because a code split three ways at the child level stays at the group even when one child leads clearly.

### Unanimous only

* Good, because it is the safest: a subcategory only where every sample agrees.
* Bad, because codes like 5812, where some rows went to delivery instead of eating out, never descend, and those are the codes people spend the most on.

### Plurality, the same rule that picked the groups

* Good, because it gives the most coverage, and it matches how the groups were chosen.
* Bad, because it guesses on ambiguous codes: 34% can win a three-way split, and a budget would count those rows against a subcategory most of them are not.

### Re-derive the group as well

* Good, because the groups would reflect fresher evidence.
* Bad, because totals move for every code whose plurality flipped, which breaks the promise ADR-0011 makes.

## More Information

* `docs/research/2026-12-15-mcc-subcategory-probe.md`: method, the full result table and how to re-run it.
* ADR-0011: where the subcategory is reported and how the MCC branch's leaf reaches it.
* Revisit when evidence from more than one wallet is available, or when the table gains codes and its groups are re-derived anyway.
