---
status: accepted
date: 2026-12-17
decision-makers: Marcus Xavier
---

# Carry the card's last four, the merchant and the raw description to transaction details on measured coverage (refines 0001 §12.1 and supersedes its field table)

## Context and Problem Statement

Issue #23: asked what a card charge was, the server could only repeat the payment processor's text. Pluggy can send more about a transaction: a `merchant` block (registered name, CNPJ, CNAE), the institution's raw text (`descriptionRaw`) and, on card purchases, the card number (`creditCardMetadata.cardNumber`). We dropped all three.

ADR-0001 §12.1's field table said `merchant.cnpj` "comes back `undefined`" on the free tier. Its 2026-07-26 amendment measured `merchant` on 22.4% of rows. On 2026-12-16 it arrived on 0 of 3,323 rows ([coverage note](../research/2026-12-16-transaction-identity-coverage.md)). The same measurement found `descriptionRaw` on nearly every row but always identical to `description`, and the card's last four on 99.3% of card rows. The table has been wrong twice. ADR-0001 is accepted and stays as written, so this record replaces the table.

The question: which of these identity fields do we store and show, and where?

## Decision Drivers

* An agent should be able to say which card made a purchase and which business is behind a charge, when Pluggy knows.
* `listTransactions` stays lean: every extra key costs tokens on up to a hundred rows.
* An empty field is omitted, never blank (the `prune()` convention).
* Personal data is kept to what answers the user's question, and never logged.
* Enrichment has come and gone once already, so the server should not need a code change when it comes back.

## Considered Options

* Store all three; show the card and the merchant when present, the raw description only when it differs from `description`; details only (chosen)
* Card only, drop the merchant and the raw description
* Accept `merchant` on the wire without storing it
* Show `descriptionRaw` always
* Show the card's last four in `listTransactions` too
* Also store the counterparty's bank, branch and account number

## Decision Outcome

Chosen option: store all three and show them in `getTransactionDetails` only.

* `card: { lastFour }` comes from `creditCardMetadata.cardNumber`. The mapper keeps only its last four digits, whatever Pluggy sends.
* `merchant: { businessName, cnpj, cnae }` comes from Pluggy's `merchant` block. The CNPJ is kept as digits only, like the counterparty document. Each member that is missing or blank is left out, and the block goes when all three are.
* `descriptionRaw` is stored verbatim and shown only when it is not exactly `description`. That is a comparison of two stored fields, not a text heuristic. Today it never differs, so today it never shows.
* `listTransactions`, the aggregates and every other tool are unchanged. Grouping or filtering by card is a separate issue.

The five values live in five new `cache.db` columns, added by CACHE migration 7. The cache's rebuild policy drops and re-harvests every row on a version change, so a cache built before this change serves the new fields after one load. `data.db` is untouched.

### Field table (replaces ADR-0001 §12.1's)

Measured on 2026-12-16 over 5 connections, 1,174 bank rows and 2,149 card rows.

| Field | BANK | CREDIT | What the server does with it |
|---|---|---|---|
| `category` / `categoryId` | present on most rows (not re-measured for #23) | same | Pluggy branch of the derivation (§12, ADR-0011) |
| `merchant.businessName` / `cnpj` / `cnae` | 0% | 0% | Stored; shown in details as `merchant` when present |
| `description` | always | always | Stored and shown; normalized into `descriptionNorm` |
| `descriptionRaw` | 94.4% | 99.8%, never different from `description` | Stored; shown in details only when it differs |
| `creditCardMetadata.cardNumber` | n/a | 99.3%, four digits | Last four stored; shown in details as `card.lastFour` |
| `creditCardMetadata.payeeMCC` | n/a | present on card purchases | MCC branch of the derivation (§12.2) |
| `paymentData` counterparty document | 46.5% | n/a | Counterparty branch of the derivation; shown as `counterparty.document` |
| `paymentData` counterparty bank, branch, account | 42–44% | n/a | Dropped |

### Consequences

* Good, because details answer "which card was this?" on 99.3% of card purchases, and in every card account one last four matches the account's own number, so the holder's card stands apart from additional and virtual ones.
* Good, because the merchant and a more useful raw description show up without a code change if Pluggy resumes enrichment, after the next sync.
* Bad, because four of the five columns are empty or never shown today. An agent sees nothing new from `merchant` or `descriptionRaw` until Pluggy's data changes.
* Bad, because the card's last four now sits in `cache.db`. It is the owner's own data, local, returned only to them and never logged, but it is one more personal value on disk.
* Bad, because upgrading rebuilds `cache.db`, so the first tool call after the upgrade re-walks every connection's full history. On the measured wallet that is about seven pages of 500 rows.
* Bad, because the table is one wallet in December 2026. It will drift again, the way §12.1's did.
* Neutral, because the counterparty's bank details stay dropped: they are third-party personal data, and the CNPJ already identifies a business better than an account number does.

### Confirmation

The e2e test for #23 drives the assembled MCP server over the real Pluggy client, reader and files, starting from a cache stamped at version 6. It checks that details show the card, the merchant and a differing raw description, omit each one Pluggy did not send, and that `listTransactions` carries none of them. A wire-to-store test pins the mapping and the rebuild. A new measurement that changes the table gets a new record.

## Pros and Cons of the Options

### Store all three, show conditionally, details only

* Good, because the one field with data today (the card) ships now, and the two without data are ready when Pluggy sends them.
* Good, because hiding an identical raw description is a presentation rule, so it can change later without a migration.
* Bad, because three merchant columns and one raw-text column cost schema and tests for data that is absent today.

### Card only, drop the merchant and the raw description

This is what the backlog's 2026-12-13 update suggested.

* Good, because it is the smallest change that delivers today's value.
* Bad, because when Pluggy sends the merchant again it takes another issue, another migration and another full re-walk to show it.

### Accept `merchant` on the wire without storing it

* Good, because the schema stops discarding the block, at almost no cost.
* Bad, because a parsed field nobody stores helps no one. Showing it still needs the columns and the migration.

### Show `descriptionRaw` always

* Good, because it is the acceptance criterion read literally.
* Bad, because today it repeats `description` on every row, which costs tokens and tells the agent nothing.

### Card's last four in `listTransactions` too

* Good, because an agent would see the card without a second call.
* Bad, because it weighs on every listed row and goes against keeping `listTransactions` lean. Questions like "how much did the additional card spend" need grouping by card, which is its own issue.

### Also store the counterparty's bank, branch and account

* Good, because it could tell apart two accounts of the same person or business.
* Bad, because it is third-party personal data kept for a question nobody asked, and the CNPJ we already show identifies a business better.

## More Information

This refines ADR-0001 §12.1 and supersedes its field table, including the 2026-07-26 amendment's figures for `merchant` and `descriptionRaw`. ADR-0001 itself is not edited. The index notes the superseded table on ADR-0001's row. The full measurement, including fields we saw and don't read, is in [the coverage note](../research/2026-12-16-transaction-identity-coverage.md).
