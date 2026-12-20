# Changelog

## 0.6.0: 2026-12-20

### Features

- **Spending by card** — `groupBy: "card"` on `summarizeTransactions` and `compareSpending`, one group per card.
  - `ownCard: true` on the account holder's own card, read from the account number Pluggy sends
  - Rows with no card number form one "sem cartão" group per account, so the groups still add up
  - The top 20 cards listed, the rest folded into "Outros"
  - In #63

- **Named cards** — `saveCard`, `updateCard`, `deleteCard` and `listCards` give a card a name and a type once.
  - A named card is one group under its name, however many numbers it has had
  - `match` gains `cardLastFour` (`"none"` for rows without a number), `card` and `cardId`
  - Names resolve when the query runs, so a saved group picks up a number added later
  - A rename rewrites the saved groups that use it, a delete leaves them with a `problem`
  - In #63

- **Account holder** — `getAccounts` and `getBalanceByAccount` say whether each account is personal (`person`, PF) or a company's (`company`, PJ).
  - Read from the connection's identity, so cards get their connection's holder
  - Left out when the bank publishes no identity or the request fails
  - Nothing new stored, ADR-0024
  - Added by @murillo-nahas in #61, thanks!

### Bug Fixes

- **Card bills paid from an unconnected account** — the card's credit no longer counts as received.
  - Only when the card's own bill lists a payment of exactly that amount on the same day
  - Each listed payment claims one credit at most, so a same-day refund of the same amount still counts
  - Refunds and reversals the bill doesn't list stay in received, and a manual correction still wins
  - In #62

- **`getBills`** — refreshes its connection first, and refuses an unavailable one like `getBillSummary`.
  - A card whose bills were never fetched returns an error instead of an empty list
  - In #62

### Notes

- The first start after upgrading rebuilds `cache.db`, which now also keeps each card's bills, so the first call re-reads every connection's history from Pluggy. `data.db` gains two tables for named cards and keeps every correction, rule, closing day and spending group.
- Received for a period you already asked about can be lower than in 0.5.0, by the card bill payments made from accounts that aren't connected.

## 0.5.0: 2026-12-17

### Breaking Changes

- **Monthly totals count card purchases by bill** — `summarizeTransactions` and `compareSpending` put a card purchase in the month of the bill it landed on, not the month it was made.
  - A bill closing on the 16th or later belongs to its closing month, one closing earlier to the month before
  - Only for whole calendar months: any other range counts cards by purchase date and says why
  - `cardsBy: "date"` restores the 0.4.0 count
  - Each card's bill window comes back with the totals, the open bill marked `partial`
  - In #42

### Features

- **Spending groups** — a `match` kept under a name, with what it is for and an optional monthly limit.
  - `saveSpendingGroup`, `updateSpendingGroup`, `deleteSpendingGroup` and `listSpendingGroups`
  - Stored in `data.db`, so a cache rebuild never loses them
  - A new group whose rows are mostly another group's is refused unless forced
  - `group` on `summarizeTransactions`, `listTransactions` and `compareSpending`, counting cards by purchase date
  - In #59

- **`getSpendingGroupsStatus`** — where every spending group stands this month, or a past one, in one call.
  - Spent against the limit: `approaching` from 80%, `over` only past it
  - Earlier months up to the same day
  - A month-end projection from what was spent, instalments and recurring charges still due, and the median of what the group usually spends after that day
  - Never a linear pace, and a stale bank marks the projection `incomplete` instead of being estimated
  - A saved match today's rules refuse comes back with a `problem`, the other groups unaffected
  - In #59

- **Server instructions** — the server tells the client at initialize how amounts, saved money, stale banks and spending groups work.
  - In #59

- **`match` on `listTransactions`, `summarizeTransactions` and `compareSpending`** — for totals one filter cannot express.
  - Rules OR-ed together, the conditions inside a rule AND-ed, plus rules that exclude
  - Category, CPF/CNPJ, CNPJ root, text, regex, account, payment method, MCC and amount range
  - Paging and totals stay exact
  - A regex that could backtrack for minutes is refused before any query
  - In #54

- **`previewSpendingGroup`** — what a `match` catches in each of the last six months and the current one.
  - Hits per rule and top counterparties
  - Rows an exclude removed, and rows that nearly matched
  - Each month equals `summarizeTransactions` for that month
  - In #54

- **`compareSpending`** — spending in two date ranges side by side, group by group, biggest change first.
  - A group with spending in only one range is `new` or `gone` instead of ±100%
  - Day count and spending per day for each range, so a half month can sit next to a full one
  - Range totals equal two `summarizeTransactions` calls with the same filters
  - In #36

- **Subcategories** — the finer category Pluggy sends below the 22 groups, such as food delivery or ride-hailing.
  - Shown on every transaction next to its group
  - `categories` takes any of the 130 ids, `groupBy: "subcategory"` groups by them, `setCategory` corrects to them
  - `withoutSubcategory` says when a subcategory total is a lower bound
  - In #47

- **`listInvestmentTransactions`** — contributions, redemptions, income tax and IOF on your investments.
  - Totals per currency and type over the whole range, not just the page
  - Fully withdrawn positions included, flagged `withdrawn`
  - Stocks and treasury bonds named under `noHistoryFromBank` instead of reading as zero
  - In #38

- **Stale connections** — `listSources` and `doctor` flag a connection that has not synced for 7 days, whatever status Pluggy reports.
  - In #37

- **`getTransactionDetails`** — which card made a purchase, and the business behind a charge.
  - The card's last four digits, the only part of the number stored
  - Merchant name, CNPJ and CNAE when Pluggy sends them
  - `descriptionRaw` only when it differs from `description`
  - In #58

### Bug Fixes

- **Transfers between your own accounts** — a PIX whose other side carries your CPF no longer counts as spending and income.
  - The CPF comes from Pluggy's identity endpoint, once per connection, and nothing else from that answer is stored
  - A credit now names the payer as its counterparty, not you
  - A manual correction still wins
  - In #37

- **Money set aside** — contributions to investments and savings pots no longer count as spending, nor redemptions as income.
  - Reported as `saved: { deposited, withdrawn, net }` in `summarizeTransactions` and `compareSpending`
  - Interest and dividends still count as income
  - In #53

- **Card bill payments** — paying a card bill from a checking account no longer counts on top of the purchases it paid.
  - A checking debit and a connected card's credit of the same amount, at most three days apart, both leave the totals
  - Whatever the bank calls them, not only when Pluggy labels them
  - A payment to a card that isn't connected still counts, as the only record of that spending
  - In #56

- **`getBillSummary`** — instalments still owed on the open bill are counted per purchase.
  - A second purchase from a merchant whose first plan had finished is no longer zeroed
  - Two purchases running at once with the same description stay apart
  - In #40

- **`getLoans`** — a contract whose kind is `constructor`, `toString`, `hasOwnProperty` or `__proto__` is refused like any unknown kind.
  - Its connection is listed under `unavailable` while the others still answer
  - In #52

### Notes

- The first start after upgrading rebuilds `cache.db`, so the first call re-reads every connection's history from Pluggy. `data.db` gains two tables, for your CPF and for spending groups, and keeps every correction, counterparty rule and closing day.
- Totals for a period you already asked about will differ from 0.4.0. Card purchases move to their bill's month, and transfers between your own accounts, money set aside and card bill payments leave spent and received.

## 0.4.0: 2026-12-13

### Breaking Changes

- **`getTransactions` is now `summarizeTransactions`** — same inputs, same totals, a name that says it adds up instead of listing.
  - MCP clients and prompts that call `getTransactions` by name must switch
  - `listTransactions` now points to it for totals in its first line

### Features

- **`search` on `listTransactions` and `summarizeTransactions`** — find transactions by part of a description or by the CPF/CNPJ on them.
  - Accents, case and acquirer prefixes like `PAG*` don't matter, so `ifood` finds `PAG*IFOOD`
  - A CPF or CNPJ, punctuated or not, matches the document exactly instead of the description text
  - A term that normalizes to nothing, such as `LTDA`, is refused rather than matching every row
  - In #26

- **`groupBy` on `summarizeTransactions`** — totals by category, month, merchant, counterparty or account.
  - Every group carries what was spent and received in it, and the groups add up to the headline totals
  - Merchant and counterparty stop at the top 20 by spend, with the rest folded into one `Outros` group
  - Own-account transfers and bill payments stay in their group but out of spent and received
  - The default grouping is still category, with the same fields as before
  - In #26

- **`getLoans`** — loan, financing and overdraft contracts across your connections.
  - Outstanding balance, next instalment amount, instalments paid, remaining and overdue, CET and effective rate
  - Totals per currency
  - Settled contracts and an unused overdraft stay hidden unless `includeSettled` is set
  - A connection that fails is listed under `unavailable` while the others still answer
  - In #28

- **`listRecurringPayments`** — subscriptions, fixed bills and regular income found in the cached transactions.
  - Cadence, typical and latest amount, the old price after an increase, and when the next charge is due
  - Debits and credits listed apart
  - Cancelled series hidden unless `includeInactive` is set
  - No extra Pluggy call: it reads the same cache as the transaction tools
  - In #30

### Notes

- `getLoans` has no next due date. The bank sends none, so the tool gives the contract's end date and the next amount instead of projecting a date. A CET of zero means the bank did not report one, and it is left out rather than shown as free credit. Loans are still not part of `getBalance`.
- `listRecurringPayments` only counts charges that repeat at the exact same amount, so a bill that changes every month, like electricity, is not listed. A new price has to repeat once before it counts as an increase.
- Architectural decisions now live in one record each under `docs/adr/`, starting at 0002.

## 0.3.1: 2026-07-31

### Bug Fixes

- **`listTransactions`** — a PIX transfer whose receiver has no document on file no longer takes the whole page down with it.
  - Pluggy sends `documentNumber: null` there, and the schema accepted only `undefined`
  - Fixed by @Trecto34 in #25

- **Starting under an old Node** — the CLI now says which version it needs and which one it got, instead of crashing inside the module loader.
  - `node:sqlite` used to throw `ERR_UNKNOWN_BUILTIN_MODULE` before any of our code ran
  - The message points at PATH, since `npx` runs whatever node comes first and an MCP client never reads your shell profile
  - The floor is still 22.13.0, and a version string we cannot parse is let through rather than blocked

### Notes

- The README now recommends `npx cata-centavo@latest`. npm keeps a cache for `npx`, and a bare `npx cata-centavo` can be served out of it for months without the registry ever being asked whether something newer exists. Naming the tag makes your client check on every start.

## 0.3.0: 2026-07-31

### Features

- **`listInstalmentPlans`** — credit card purchases still being paid off, grouped back together from the rows a bank publishes one instalment at a time.
  - Merchant, purchase total, per-instalment amount, instalments paid and remaining, money still owed, and the cycle the last instalment falls due on
  - `accountId` and `connectionId` filters, `includeSettled` for the finished and reversed plans
  - Every figure says whether the bank published the rows behind it or the tool projected it from the instalments that did arrive
  - A refunded instalment cancels the position it belongs to instead of surfacing as a purchase of its own
  - A plan the bank renames halfway through stays one plan
  - An annual fee that restarts each year is flagged as a renewal rather than filtered out

### Notes

- An instalment counts as paid only once it lands on a bill the bank has closed. Rows that are posted but not yet billed count as still owed, so the answer is never smaller than the cache can prove.
- Cycles are the month a bill falls due, the same convention `getBillSummary` uses.
- The purchase total is absent when the cache does not reach back to the first instalment. What is left to pay is still right, but what the purchase originally cost cannot be recovered from rows that were never cached.
- An estimated figure can land a centavo either side of the truth, because the last instalment of a plan is where the rounding goes.
- A card with no closing day stored and no bills published gets no final cycles, and the response says to call `setClosingDay`.

## 0.2.0: 2026-07-31

### Features

- **`getInvestments`**: a new tool listing the active investment positions held across your configured connections. Each position reports its institution, name, type, current balance and currency, plus quantity when the provider supplies one. Totals arrive grouped by currency and cover every selected position, not only the ones on the page you are reading.
- **`getInvestments`**: takes an optional `connectionId` to narrow the result to a single connection, and walks larger portfolios through a cursor at up to 100 positions per call.
- **`getInvestments`**: when one connection fails and others answer, the positions that did arrive still come back, and the failed connection is named under `unavailable`. If every selected connection fails, the tool says so rather than returning a zero, so an outage never reads as an empty portfolio.

### Notes

- Positions carry current value only. No cost basis, profit, return rate or asset allocation, and no currency conversion or combined total across currencies. Pluggy's fields for those are not comparable between position types, and a precise-looking wrong number is worse than no number at all.
- Fully withdrawn positions are hidden. Zero-valued positions that are still open stay visible.
- Releases now publish from GitHub Actions with npm provenance, so a published tarball can be traced back to the commit and the workflow run that built it.

## 0.1.2: 2026-07-29

### Bug Fixes

- **Configuration**: quotes, backticks and square brackets wrapped around a Pluggy environment variable are now trimmed off before the value is used. Pasting a credential with its surrounding punctuation still attached no longer fails validation.
- **`PLUGGY_ITEM_IDS`**: accepts semicolons and newlines as separators, in addition to commas.

## 0.1.1: 2026-07-29

### Bug Fixes

- **`getBillSummary`**: correctly identifies a locally configured card's open cycle by its due month when its closing and due dates cross a month boundary. The reported closing date and `posted`/`future` totals now describe the same bill.
- **`getBillSummary`**: when the closing day equals the due day, treats the due date as falling in the following month. Transactions stay in the current bill instead of moving into the future cycle.
