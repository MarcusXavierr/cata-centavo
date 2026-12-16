# [BE] Add text search and flexible grouping to listTransactions and getTransactions

**Type:** Story
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#26](https://github.com/MarcusXavierr/cata-centavo/issues/26)
**Status:** created
**Size:** 3–4 days

## Goal

Let an agent answer per-merchant and per-month spending questions ("how much at iFood this year?", "how did groceries evolve?") in one call, with the sums done on the server instead of in the model's head.

Both changes ship in a single PR: they touch the same query and the same two tools.

## Scope

- Add a text search to listTransactions and getTransactions so merchants can be found by name
- Let getTransactions group totals by month, merchant, counterparty or account

---

### Add a text search to listTransactions and getTransactions so merchants can be found by name

Let an agent answer "how much did I spend at iFood this year?" with one call, by filtering transactions on description or counterparty.

#### Context

Both transaction tools filter by date, category, amount and account, but not by what the row says. A question about one merchant today means paging every transaction in the range and reading descriptions in the model's head, which is slow and is exactly where totals go wrong. The cache already holds `description_norm` and the counterparty `document` (CPF/CNPJ), so the filter is a query change, not new data.

#### Where to look

`buildQuery` in `src/storage/transactions.ts` composes the filters and is shared by both tools; `getTransactions` totals in `src/core/aggregate.ts` over whatever that query returns, so a filter added there reaches both tools at once.

#### What needs to happen

Add an optional `search` input to both tools. Match it accent- and case-insensitively against the normalized description, and as an exact match when it looks like a CPF/CNPJ. The cursor of `listTransactions` already refuses a filter mismatch; `search` joins the filters it checks.

#### Acceptance criteria

* `search: "ifood"` returns rows whose description contains `IFOOD`, `iFood *Restaurante` or `ifood.com`, and nothing else.
* `search` with a CNPJ, punctuated or not, returns every row carrying that counterparty document.
* `getTransactions` with `search` totals only the matching rows, and its totals equal the sum of the same `listTransactions` call.
* A cursor minted with one `search` value is refused when reused with another.

---

### Let getTransactions group totals by month, merchant, counterparty or account

#### Goal

Let `getTransactions` return totals grouped by something other than category, so "how did my grocery spending evolve month by month?" and "where do I spend the most?" are one call with server-side sums.

#### Context

Today the only grouping is the resolved category. Any other breakdown forces the model to page raw rows and add them up itself, and summing 80 amounts by hand is where the answers go wrong. The server already does the sums in integer cents and excludes self-transfers; it just needs another axis to group on.

#### Where to look

`aggregate` in `src/core/aggregate.ts` keys its `groups` map on `row.category`; the grouping key is the one thing that changes. Merchant should group on `description_norm`, the same normalization instalment plans already use, rather than on the raw string.

#### What needs to happen

Add an optional `groupBy` input (`category` by default, plus `month`, `merchant`, `counterparty`, `account`). Months follow the São Paulo calendar day already stored as `local_date`. Large groupings need a cap and an "others" bucket so a year grouped by merchant doesn't return 900 rows.

#### Acceptance criteria

* Without `groupBy`, the response is unchanged.
* `groupBy: "month"` over Jan–Jun returns six groups whose totals add up to the ungrouped `spentCents`.
* `groupBy: "merchant"` returns the top N merchants by spend plus one "others" group, and the totals still add up.
* Self-transfers and card bill payments stay excluded under every grouping.
