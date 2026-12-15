# The MCC table's subcategories: a pair-count probe

Date: 2026-12-15. Triggered by issue #44. Informs `src/core/mcc.ts` and ADR-0012.

## Why

The MCC table maps a card transaction's merchant category code to one of the 22 groups when nothing else categorizes the row, which is what happens once the transaction enrichment stops. Issue #44 reports Pluggy's subcategories next to the groups, so the same fallback should reach a subcategory where the evidence is clear: a ride-hailing charge should come back as Taxi and ride-hailing, not just Transportation, after Pluggy goes quiet.

## Method

`scripts/probe-mcc-category-pairs.mjs`, read-only, against the same wallet the table was first derived from. It authenticates, lists every `CREDIT` account of each configured item, walks `GET /v2/transactions` to the end for each, and for every row that carries both `creditCardMetadata.payeeMCC` and `categoryId` adds one to a counter keyed by that pair.

That counter is all it keeps. No amount, date, description, document, counterparty name, transaction id, account id or item id is stored or printed. The committed output, `2026-12-15-mcc-category-pairs.json`, is `{ mcc: { categoryId: count } }` and nothing else; a test checks that every key is digits and every value an integer.

This run counted 1904 card transactions across 103 codes.

## The rule

Each code keeps the group the table already gives it, so category totals do not move. Within that group, counting only the code's samples that roll up to it, the walk starts at the group and steps to a child when that child's subtree holds **more than half** of the samples counted at the current level. It repeats below the child and stops where no child has a strict majority. A tie, or exactly half, is not a majority. `subcategoryAgreeing` is the number of samples under the chosen id. ADR-0012 records why strict majority won over unanimity, plurality and re-deriving the group.

The rule is `descendByMajority` in `src/core/mcc.ts`. `tests/core/mcc.test.ts` re-derives every row from the committed JSON, so the table and the evidence cannot drift apart silently.

## Result

38 of the 87 codes descend to a subcategory; 49 stay at their group. 4121 (ride-hailing) descends to `19010000` with all 283 of its samples.

`Samples in group` counts this run's samples that roll up to the code's group. It is not the table's original `samples`, which came from the 2026-07-26 run, so `subcategoryAgreeing` can exceed `agreeing`.

| MCC | Group | Samples in group | Subcategory | Agreeing |
|---|---|---|---|---|
| 780 | `05000000` Transfers | 2 | stays at the group |  |
| 1740 | `17000000` Housing | 1 | stays at the group |  |
| 2741 | `07000000` Services | 3 | stays at the group |  |
| 3247 | `12000000` Travel | 6 | `12010000` Airport and airlines | 6 |
| 3300 | `12000000` Travel | 2 | `12010000` Airport and airlines | 2 |
| 4111 | `19000000` Transportation | 2 | `19020000` Public transportation | 2 |
| 4121 | `19000000` Transportation | 283 | `19010000` Taxi and ride-hailing | 283 |
| 4131 | `19000000` Transportation | 17 | `19020000` Public transportation | 17 |
| 4722 | `12000000` Travel | 52 | `12020000` Accomodation | 48 |
| 4812 | `07000000` Services | 7 | `07010000` Telecommunications | 7 |
| 4814 | `07000000` Services | 16 | `07010000` Telecommunications | 16 |
| 4816 | `09000000` Digital services | 4 | stays at the group |  |
| 4899 | `09000000` Digital services | 17 | stays at the group |  |
| 5131 | `08000000` Shopping | 3 | stays at the group |  |
| 5139 | `08000000` Shopping | 3 | `08040000` Clothing | 3 |
| 5199 | `08000000` Shopping | 8 | stays at the group |  |
| 5211 | `17000000` Housing | 5 | `17030000` Houseware | 5 |
| 5300 | `10000000` Groceries | 14 | stays at the group |  |
| 5309 | `08000000` Shopping | 2 | stays at the group |  |
| 5310 | `08000000` Shopping | 19 | stays at the group |  |
| 5311 | `08000000` Shopping | 20 | `08060000` Bookstore | 12 |
| 5331 | `08000000` Shopping | 5 | stays at the group |  |
| 5411 | `10000000` Groceries | 105 | stays at the group |  |
| 5422 | `10000000` Groceries | 79 | stays at the group |  |
| 5441 | `10000000` Groceries | 6 | stays at the group |  |
| 5451 | `10000000` Groceries | 3 | stays at the group |  |
| 5462 | `10000000` Groceries | 163 | stays at the group |  |
| 5499 | `11000000` Food and drinks | 20 | `11020000` Food delivery | 14 |
| 5541 | `19000000` Transportation | 4 | `19050001` Gas stations | 4 |
| 5611 | `08000000` Shopping | 6 | `08040000` Clothing | 6 |
| 5651 | `08000000` Shopping | 38 | `08040000` Clothing | 38 |
| 5655 | `08000000` Shopping | 2 | `08070000` Sports goods | 2 |
| 5661 | `08000000` Shopping | 6 | `08040000` Clothing | 6 |
| 5691 | `08000000` Shopping | 4 | `08040000` Clothing | 4 |
| 5697 | `08000000` Shopping | 2 | `08040000` Clothing | 2 |
| 5698 | `08000000` Shopping | 2 | `08040000` Clothing | 2 |
| 5699 | `08000000` Shopping | 1 | `08040000` Clothing | 1 |
| 5714 | `17000000` Housing | 1 | `17030000` Houseware | 1 |
| 5722 | `08000000` Shopping | 4 | `08020000` Electronics | 4 |
| 5732 | `08000000` Shopping | 2 | `08020000` Electronics | 2 |
| 5734 | `08000000` Shopping | 47 | `08020000` Electronics | 38 |
| 5812 | `11000000` Food and drinks | 169 | `11010000` Eating out | 124 |
| 5813 | `11000000` Food and drinks | 31 | `11010000` Eating out | 26 |
| 5814 | `11000000` Food and drinks | 124 | `11010000` Eating out | 67 |
| 5815 | `09000000` Digital services | 54 | stays at the group |  |
| 5818 | `09000000` Digital services | 4 | stays at the group |  |
| 5912 | `18000000` Healthcare | 85 | `18020000` Pharmacy | 85 |
| 5921 | `10000000` Groceries | 10 | stays at the group |  |
| 5942 | `08000000` Shopping | 25 | `08060000` Bookstore | 25 |
| 5943 | `08000000` Shopping | 4 | `08080000` Office supplies | 4 |
| 5944 | `08000000` Shopping | 3 | stays at the group |  |
| 5947 | `08000000` Shopping | 2 | stays at the group |  |
| 5962 | `12000000` Travel | 10 | stays at the group |  |
| 5963 | `08000000` Shopping | 2 | stays at the group |  |
| 5968 | `08000000` Shopping | 17 | stays at the group |  |
| 5977 | `08000000` Shopping | 21 | stays at the group |  |
| 5992 | `08000000` Shopping | 6 | stays at the group |  |
| 5999 | `08000000` Shopping | 6 | stays at the group |  |
| 6010 | `05000000` Transfers | 9 | `05100000` Credit card payment | 9 |
| 7011 | `12000000` Travel | 9 | `12020000` Accomodation | 9 |
| 7216 | `07000000` Services | 51 | stays at the group |  |
| 7221 | `07000000` Services | 1 | stays at the group |  |
| 7230 | `07000000` Services | 3 | stays at the group |  |
| 7299 | `08000000` Shopping | 1 | stays at the group |  |
| 7338 | `07000000` Services | 2 | stays at the group |  |
| 7349 | `07000000` Services | 2 | stays at the group |  |
| 7372 | `09000000` Digital services | 3 | stays at the group |  |
| 7379 | `07000000` Services | 9 | stays at the group |  |
| 7392 | `07000000` Services | 1 | stays at the group |  |
| 7395 | `07000000` Services | 1 | stays at the group |  |
| 7399 | `07000000` Services | 4 | stays at the group |  |
| 7622 | `07000000` Services | 1 | stays at the group |  |
| 7996 | `21000000` Leisure | 2 | stays at the group |  |
| 7997 | `07000000` Services | 10 | `07030000` Wellness and fitness | 10 |
| 7999 | `21000000` Leisure | 2 | stays at the group |  |
| 8011 | `18000000` Healthcare | 5 | stays at the group |  |
| 8021 | `18000000` Healthcare | 13 | `18010000` Dentist | 13 |
| 8043 | `18000000` Healthcare | 3 | `18030000` Optometry | 3 |
| 8220 | `07000000` Services | 16 | `07020002` University | 16 |
| 8299 | `07000000` Services | 18 | `07020003` School | 18 |
| 8398 | `13000000` Donations | 2 | stays at the group |  |
| 8661 | `13000000` Donations | 3 | stays at the group |  |
| 8699 | `07000000` Services | 2 | stays at the group |  |
| 8931 | `07000000` Services | 3 | stays at the group |  |
| 8999 | `07000000` Services | 7 | stays at the group |  |
| 9399 | `07000000` Services | 4 | stays at the group |  |
| 9994 | `08000000` Shopping | 1 | stays at the group |  |

### Codes that stayed at the group

Every one of them has samples in its group; none stayed for lack of evidence.

* All samples at the group itself, so there is nothing to descend to: 780, 1740, 2741, 4816, 4899, 5131, 5199, 5300, 5309, 5310, 5331, 5411, 5422, 5441, 5451, 5462, 5818, 5921, 5944, 5947, 5962, 5963, 5977, 5992, 5999, 7216, 7221, 7230, 7299, 7338, 7349, 7372, 7379, 7392, 7395, 7622, 7996, 7999, 8011, 8398, 8661, 8699, 8931, 8999, 9399, 9994.
* Most samples at the group itself, so no child reaches a majority: 5815 (Digital services, 54 samples), 5968 (Shopping, 17 samples), 7399 (Services, 4 samples).

### Flagged: a code that descends into an exclusion leaf

* **6010 → `05100000` Credit card payment** (9 of 9 samples).

Pluggy itself files these card rows as credit card payments, so the table keeps the descent. The consequence is worth knowing: once the enrichment stops, a card row that reaches its category through this code is excluded from `spent`, like any other card bill payment. Rows Pluggy or the snapshot already categorized are unaffected.

### Codes the probe saw that the table does not have

3248 (3), 5200 (1), 5712 (1), 5719 (1), 5817 (3), 5945 (1), 5970 (2), 5993 (1), 5994 (1), 6051 (1), 7512 (1), 7922 (1), 7991 (3), 8099 (2), 8641 (1), 9402 (2). They are not added: a new code would change category totals, which this issue promises not to do. Adding them is a separate re-derivation of the groups.

## How to re-run

1. `node scripts/probe-mcc-category-pairs.mjs > docs/research/<date>-mcc-category-pairs.json` with `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` and `PLUGGY_ITEM_IDS` set. Check the file holds only digit keys and integers.
2. For each `MCC_CATEGORIES` entry, run `descendByMajority(entry.category, pairs[entry.mcc])` and write the result into the row's `subcategory` and `subcategoryAgreeing` (drop both when it returns `null`).
3. Point the lock test in `tests/core/mcc.test.ts` at the new JSON, and bump the `cache.db` migration version so existing caches re-seed `mcc_categories`.
