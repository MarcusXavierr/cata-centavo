---
status: accepted
date: 2026-12-19
decision-makers: Marcus Xavier
---

# Group and filter spending by card, keyed by account and last four or by a name the user gives (refines 0002, 0015 and 0019; builds on 0021)

## Context and Problem Statement

Issue #57: the user wants to know how much each card spent. One credit card account in Pluggy carries the account owner's card, any additional physical cards and the virtual cards, and their purchases all land on the same bill. Since ADR-0021 every card row carries the card's last four, but nothing could total or filter by them.

A probe of the real data, described here without values, showed what the design has to live with. Several accounts have more than one card number. Some numbers appear once and never again, which is what a single-use virtual card looks like. Pluggy's `creditData.additionalCards` list is wrong both ways: it lists cards that never show up on a row and misses cards that do. And on every account that has card numbers, exactly one last four equals the last four of the account's own `number`: that one is the account owner's card.

The question: what identifies a card in totals and in filters? The key, the filter and the label have to agree, so they are decided together.

## Decision Drivers

* The groups add up, per account and overall, like every other axis (ADR-0002).
* Every bucket can be filtered back to exactly its rows with `match`.
* A card lands in the same bucket whatever the date range, because `compareSpending` joins groups by key (ADR-0006).
* The server does not guess which card is virtual or whose a card is.
* What the user tells the server about a card survives a cache rebuild.

## Considered Options

* Key by account + last four, let the user name cards in `data.db`, and filter with `match` conditions (chosen)
* A top-level `card` filter
* Last four alone as the key
* Fold cards that look virtual into one bucket
* No cap on the number of card buckets
* Label cards from `creditData.additionalCards`
* Drop rows without a card number, or put them all in one shared bucket
* Resolve card names into account + last-four rules before the SQL runs
* Only accept a card's id in a saved match, never its name

## Decision Outcome

Chosen option: key by account + last four, let the user name cards, and filter through `match`.

**The bucket key.** `groupBy: "card"` puts each row in exactly one bucket:

1. a card the user named, if the row's account and last four are saved under it;
2. otherwise the row's account and last four;
3. otherwise, for a row with no card number (bill payment credits, fees, checking-account rows), its account's "sem cartão" bucket.

A named card answers with `card` and `cardType`; any other bucket with `accountId` and `lastFour` (absent for "sem cartão"). Like merchants, the 20 cards that spent most are listed and the rest fold into "Outros". `cardBucketKey` and `cardBucket` encode and decode the key in one module, so the formatter never parses a string it didn't write.

**The own card.** `ACCOUNT.number` is now read from Pluggy and kept as `credit.ownCardLastFour` (its last four digits only, never the full number). The bucket whose last four matches gets `ownCard: true` and a "titular" label. The field is not called `holder` because `getAccounts` already uses `holder` for whether an account is personal or a company's (ADR-0024). `getAccounts` does not show the field.

**Named cards** live in `data.db` (DATA migration 5): `named_cards` with a unique folded name (the spending groups' fold, now `nameKey`) and a type (`titular`, `adicional` or `virtual`), and `named_card_members` with one owner per `(account_id, last_four)`. The tools are `saveCard`, `updateCard`, `deleteCard` and `listCards`; `listCards` shows every number seen in the cache so the agent can ask the user about them. A card can cover several numbers, so a reissued card keeps its spending under one name. Renaming a card rewrites the saved spending groups that use the old name, in the same transaction. Deleting one leaves those groups with a `problem` until they are updated (ADR-0019), and `deleteCard` lists them in `groupsNaming`.

**The filter** is three `match` conditions appended after the existing ones, so every stored match keeps its layout (ADR-0015):

* `cardLastFour`: the last four, or `"none"` for rows without a number. Pair it with `accountId` to pin one card.
* `card`: a saved card's name, accents and case aside.
* `cardId`: a saved card's id (`card_` plus 12 hex digits, as `listCards` shows it). Added at Marcus's request during implementation.

`card` and `cardId` are resolved in SQL when the query runs, through `userdata.named_card_members`, so a number added to a card later is caught by every saved group that uses it with no change to the group. A name or id that no saved card has is refused by the tools and is a `problem` in a saved group. A group saved with `cardId` needs no rewrite when the card is renamed.

### Consequences

* Good, because "how much did Ana's card spend" is one call, by name or by id.
* Good, because every bucket can be filtered back, and the per-account and overall sums hold.
* Good, because a reissued card stays summed under one name, and the account owner's card is known without any setup.
* Bad, because with no account filter, checking accounts show up as "sem cartão" buckets in a by-card answer.
* Bad, because a card is only known as additional or virtual once the user names it.
* Bad, because a CREDIT account without `creditData` gets no own-card mark.
* Bad, because deleting a name breaks the groups that use it until they are updated, and renaming rewrites saved groups' matches, a write the user didn't make directly.
* Bad, because `card` and `cardId` read `userdata` inside the match SQL, so a query that applies `match` has to run on the connection with `data.db` attached.
* Bad, because a stored match using these conditions makes an older server report a `problem` for that group.
* Neutral, because there is no CACHE migration: `card_last_four` already exists and keeps its meaning, and accounts are read live.

### Confirmation

`tests/mcp/spending-by-card.test.ts` drives the assembled server: buckets per card that add up per account and overall, the own-card label, the 20-card cap, every bucket filtered back by `cardLastFour`, naming, filtering by name and by id with the same result, a saved group that keeps up with a new number and a rename (by name and by id), and the `problem` after a delete. `tests/storage/named-cards.test.ts` covers the migration from 4 to 5 keeping spending groups, corrections and closing days, and named cards surviving a cache rebuild.

## Pros and Cons of the Options

### A top-level `card` filter

* Good, because it is the easiest to type.
* Bad, because it is a second way to say the same thing that cannot be saved in a group, OR-ed with other rules or excluded.

### Last four alone as the key

* Good, because the key is shorter.
* Bad, because two accounts can have cards with the same last four, and they would merge into one bucket.

### Fold cards that look virtual into one bucket

Few rows, or not on Pluggy's list.

* Good, because the list is tidier.
* Bad, because it misfiles a real second card that Pluggy doesn't list, and a card's bucket would depend on the date range, which breaks `compareSpending`.

### No cap on the number of card buckets

* Good, because nothing is hidden.
* Bad, because the response grows without limit as single-use cards pile up.

### Label cards from `creditData.additionalCards`

* Good, because it matches the issue's wording.
* Bad, because it is wrong both ways on real data.

### Drop rows without a card number, or put them all in one shared bucket

* Good, because the list is shorter.
* Bad, because the groups stop adding up per account.

### Resolve card names into account + last-four rules before the SQL runs

* Good, because the match SQL never reads `userdata`.
* Bad, because a saved group would freeze the card's numbers at save time, and the preview's per-rule flags would no longer line up with the rules the user wrote.

### Only accept a card's id in a saved match, never its name

* Good, because it survives a rename for free.
* Bad, because the user and the agent talk about cards by name, and a match made only of ids is opaque. Both are accepted instead: the name for reading, the id for a reference that never needs rewriting.

## More Information

Refines ADR-0002 (a new axis that still adds up), ADR-0015 (new conditions appended last), and ADR-0019 (saved matches checked against the saved cards on every read). Builds on ADR-0021, which stores the card's last four on each row.
