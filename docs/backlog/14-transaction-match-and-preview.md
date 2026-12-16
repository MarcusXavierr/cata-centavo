# [BE] Add a structured `match` filter to the transaction tools and a previewSpendingGroup tool to check it

**Type:** Story
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#48](https://github.com/MarcusXavierr/cata-centavo/issues/48)
**Status:** created
**Size:** 3 days
**Enables:** [#45](https://github.com/MarcusXavierr/cata-centavo/issues/45)

## Goal

Let an agent describe "which transactions count" as one structured `match` (categories, CNPJ, regex, account, MCC, amount, combined with OR, AND and exclusions), try it on real data, and see whether it catches what it should before anything is saved.

## Context

Questions like "how much goes to delivery?" or "to the car?" rarely fit one filter: delivery is a subcategory plus iFood paid by PIX minus iFood Mercado, the car is a fuel subcategory plus one mechanic's CNPJ plus parking. Today `listTransactions` and `summarizeTransactions` take flat filters that AND together and a single `search` term (`transactionFilterFields` in `src/mcp/tools/transaction-input.ts`), so the agent can't express an OR or an exclusion, and a wrong guess is only visible if it reads every row. Spending groups will save this exact object and evaluate it unattended, so the object the agent tests and the object that gets saved have to be the same one.

## What needs to happen

- **One `match` shape**, accepted by `listTransactions`, `summarizeTransactions` and `compareSpending`, and ANDed with their existing filters. `match` is `any` (OR) of rules, each rule an `all` (AND) of conditions, plus an optional `exclude` list of rules. Conditions: category id from the tree (matching descendants, as the `categories` filter does), exact CPF/CNPJ, CNPJ root (the first 8 digits, so every branch of one company), text (the same normalized substring `search` uses), regex over the normalized description, account id or type, payment method, MCC, amount range. JSON only, never SQL.
- **Validate on input.** An invalid or overly long regex, an unknown category or a malformed document is refused with a message naming the condition. Regex runs case- and accent-insensitive over the normalized description; whether it runs in JS over rows or as a function registered on the `node:sqlite` connection depends on what Node 22.13 supports, which hasn't been checked.
- **`previewSpendingGroup`** takes a `match` and returns: the total per month for the last six months, the top counterparties matched (count and sum), which rule caught how many rows, and near misses: rows that satisfy part of a rule or were removed by an `exclude`, so the agent can see what was left out as well as what got in.

## Acceptance criteria

* `any: [{category: "11020000"}, {regex: "ifood|rappi"}], exclude: [{text: "ifood mercado"}]` returns delivery rows and iFood PIX payments, but no iFood Mercado row, and `summarizeTransactions` with that `match` equals the sum of the listed rows.
* A CNPJ-root condition matches two branches of the same company with different full CNPJs.
* A regex that doesn't compile is refused before any query runs, with the offending condition in the message.
* The preview of the delivery `match` lists the excluded iFood Mercado rows as near misses, and its monthly totals match `summarizeTransactions` month by month.
