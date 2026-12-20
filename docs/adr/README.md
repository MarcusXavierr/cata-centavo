# Architecture decision records

One decision per file. An accepted record is never edited; a change of mind gets a new record, and the old one's status becomes `superseded by ADR-NNNN`. A record that only narrows or extends an earlier one says which section it refines. Numbers are never reused.

| Number | Title | Status |
| --- | --- | --- |
| [0001](0001-stack-and-architecture.md) | Stack, architecture and distribution | accepted (§14.1's loans-as-accounts part superseded by ADR-0004; §12.1's field table superseded by ADR-0021) |
| [0002](0002-transaction-grouping-axes.md) | Group transactions by month, merchant, counterparty or account, with spent and received in every group | accepted |
| [0003](0003-transaction-text-search.md) | Search transactions by normalized description or exact CPF/CNPJ in one `search` input | accepted |
| [0004](0004-loans-are-contracts-not-accounts.md) | Loans are contracts reached through getLoans, not LOAN accounts | accepted |
| [0005](0005-detect-recurring-payments-locally.md) | Detect recurring payments locally from the cache instead of Pluggy's recurring-payments endpoint (refines 0001 §14.2) | accepted |
| [0006](0006-compare-spending-between-periods.md) | Compare spending between two periods by joining uncapped groups on spent only (refines 0002) | accepted |
| [0007](0007-investment-history-includes-withdrawn-positions.md) | Investment history walks withdrawn positions too (refines 0001 §16.1's liquidated-investment filter for listInvestmentTransactions) | accepted |
| [0008](0008-self-transfers-by-owner-cpf.md) | Recognise self-transfers by the owner's CPF as a derivation branch, storing only the CPF in data.db (refines 0001 §10 and §12.3) | accepted |
| [0009](0009-one-instalment-identity-for-bills-plans-and-recurrences.md) | One instalment identity for the bill summary, the plan list and recurring payments (refines 0005 and 0001 §14.3) | accepted |
| [0010](0010-count-card-spending-by-bill.md) | Count credit card spending by the bill it landed on (refines 0006 and 0002) | accepted |
| [0011](0011-subcategory-from-the-winning-branch.md) | Report the subcategory of the branch that decided the category, and accept any tree id as input (refines 0001 §12.3–§12.4 and 0002) | accepted |
| [0012](0012-mcc-table-descends-by-strict-majority.md) | Let the MCC table descend to a subcategory only on a strict majority, keeping each code's group (refines 0001 §12.2's MCC amendment) | accepted |
| [0013](0013-count-money-set-aside-as-saved.md) | Count money set aside as saved, apart from spending and income (refines 0002 and 0006) | accepted |
| [0014](0014-interest-and-dividends-stay-income.md) | Keep interest and dividends in received rather than saved | proposed |
| [0015](0015-structured-match-filter-evaluated-in-sql.md) | Select transactions with a structured `match` (OR of AND-rules, minus exclusions) compiled to SQL, with regex as a registered function under a safety policy (refines 0003) | accepted |
| [0016](0016-preview-spending-group-mirrors-summarize.md) | Preview a `match` over six full months plus the current one, counted by purchase date by default, through the same read and formatter as `summarizeTransactions` (refines 0006 and 0010) | accepted |
| [0017](0017-let-a-deep-module-grow-to-500-lines.md) | Let a deep module grow to 500 lines before the file-size sensor warns | accepted |
| [0018](0018-recognise-card-bill-payments-by-matching-the-connected-card.md) | Recognise a card bill payment by matching the checking debit to the connected card's credit (refines 0002 and 0011) | accepted |
| [0019](0019-spending-groups-saved-matches-revalidated-and-projected.md) | Save spending groups as normalized matches in data.db, revalidate them on every read, and project the month from scheduled items plus the usual variable rest (refines 0015 and 0016) | accepted |
| [0021](0021-carry-transaction-identity-on-measured-coverage.md) | Carry the card's last four, the merchant and the raw description to transaction details on measured coverage (refines 0001 §12.1 and supersedes its field table) | accepted |
| [0022](0022-recognise-unconnected-bill-payments-from-the-cached-bill.md) | Recognise a card bill payment from the card's cached bill when no checking debit matches (refines 0018) | accepted |
| [0023](0023-group-and-filter-spending-by-card.md) | Group and filter spending by card, keyed by account and last four or by a name the user gives (refines 0002, 0015 and 0019; builds on 0021) | accepted |
| [0024](0024-account-holder-person-or-company.md) | Tell a personal (PF) connection from a company (PJ) one by the identity's tax number, read on demand and never stored (refines 0008) | accepted |
