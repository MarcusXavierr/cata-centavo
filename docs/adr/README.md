# Architecture decision records

One decision per file. An accepted record is never edited; a change of mind gets a new record, and the old one's status becomes `superseded by ADR-NNNN`. Numbers are never reused.

| Number | Title | Status |
| --- | --- | --- |
| [0001](0001-stack-and-architecture.md) | Stack, architecture and distribution | accepted (§14.1's loans-as-accounts part superseded by ADR-0004) |
| [0002](0002-transaction-grouping-axes.md) | Group transactions by month, merchant, counterparty or account, with spent and received in every group | accepted |
| [0003](0003-transaction-text-search.md) | Search transactions by normalized description or exact CPF/CNPJ in one `search` input | accepted |
| [0004](0004-loans-are-contracts-not-accounts.md) | Loans are contracts reached through getLoans, not LOAN accounts | accepted |
