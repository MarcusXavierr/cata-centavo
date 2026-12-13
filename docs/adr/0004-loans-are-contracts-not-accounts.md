---
status: accepted
date: 2026-12-13
decision-makers: Marcus Xavier
---

# Loans are contracts reached through getLoans, not LOAN accounts

## Context and Problem Statement

ADR 0001 §14.1 says `getAccounts` merges `GET /accounts`, `/investments` and `/loans` into one account shape whose `type` is `BANK | CREDIT | INVESTMENT | LOAN`, and that `getBalance` reports an owed total as its own labelled figure. Its 2026-07-26 amendment repeats that Phase 1 maps `/loans` results to `LOAN`. None of it shipped: `toAccountType` rejects anything but `BANK`/`CREDIT`, `client.getAccounts` never calls `/loans`, and `ACCOUNT_TYPES.loan` plus `balance.ts`'s `loanCents`/`hasLoans` are dead code. Investments already left that model for a dedicated `getInvestments`.

Issue #28 asks for a `getLoans` tool. How should a loan enter the domain, and what does it mean for the parts of §14.1 that promised loans inside accounts and balances?

A shape probe of `GET /loans` (2026-12-13; key names, types and numeric scale only, three contracts on two of five connections) settles the facts the decision rests on. A contract carries a contracted amount, an outstanding balance, instalment counts, a CET and rate entries, and dates for the contract's start, its first instalment and its end. It has no field for the next instalment's due date. `kind` says `LOAN` on an overdraft, which only `type: CHEQUE_ESPECIAL` gives away. `CET` is a fraction, and `0` on the overdraft means "not reported". The findings are recorded in `docs/plans/2026-12-13-get-loans-design.md`.

## Decision Drivers

* Answer "how much do I owe, and how much is the next payment?" with what the bank actually reported, never a guess.
* Keep a debt from being added to money the user has (ADR 0001 §14.1, pitfall #1).
* An unrecognised wire value is a parse failure, never a silent default (ADR 0001 §14.1 amendment, `toAccountType`).
* No defensive or presumptive code without evidence (CLAUDE.md).
* Scope of #28: two to three days, no change to tools other teams are editing in parallel.

## Considered Options

* A separate `LoanContract` domain type behind `Bank.getLoans` and a `getLoans` tool; `getBalance` and `getAccounts` keep excluding loans for now
* Map `/loans` rows to `LOAN` accounts as §14.1 promised, and turn on `getBalance`'s owed figure
* Add `getLoans`, and also have `getBalance` sum `collectLoans` outstanding balances in the same change

## Decision Outcome

Chosen option: "A separate `LoanContract` domain type behind `Bank.getLoans` and a `getLoans` tool", because a loan's facts (instalments, CET, effective rate, contract end, settlement) have no place in an `Account`, and because changing `getBalance`'s contract is a decision of its own that #28 does not need.

The decision includes these rules, which the tool and the mapper enforce:

* A contract is settled when its outstanding balance is exactly `0` and it has no due and no overdue instalments. An unknown balance is never settled. Settled contracts appear only with `includeSettled`.
* `kind` is the closed union `loan | financing | invoiceFinancing | overdraft`. It is `overdraft` when `type === "CHEQUE_ESPECIAL"` or `kind === "UNARRANGED_ACCOUNT_OVERDRAFT"`, otherwise it follows `kind`. A `kind` outside Pluggy's four values is a `ResponseShapeError`, and that connection is reported unavailable.
* The next instalment's due date is not reported and never projected, because the payload has no such field. The contract end date (`contractDueDate`) and the next instalment amount are reported instead, and the tool description says so.
* A CET of `0` is reported as unknown (field absent), never as 0%.

This supersedes, in ADR 0001 §14.1, the part where `getAccounts` merges `/loans` and `type` includes `LOAN`, the part where `getBalance` reports an owed total, and the 2026-07-26 amendment's "maps their results to … `LOAN`". The investment half of those sentences is not affected by this record.

### Consequences

* Good, because loans get a shape that holds what the bank reports about them, in integer cents and percent strings, without bending `Account` around fields only debts have.
* Good, because a debt cannot leak into a cash total: `getBalance` never sees a loan.
* Good, because the overdraft is labelled as an overdraft, and a new Pluggy `kind` is visible as an unavailable connection rather than misfiled.
* Bad, because `getBalance` still leaves debt out of its answer. A user asking "what is my position?" has to call two tools until the follow-up lands.
* Bad, because `ACCOUNT_TYPES.loan`, `loanCents` and `hasLoans` stay as dead code until the follow-up removes or replaces them, and ADR 0001 §14.1 now reads as describing something that does not exist.
* Bad, because an unknown `kind` costs that connection all of its loans until a schema fix ships.
* Bad, because "when is the next payment?" gets the contract's end date, which on a long contract is far from the next instalment.
* Neutral, because the `getLoans` totals skip contracts with an unknown balance, and the only signal is the missing `outstanding` on that contract.

### Confirmation

* `tests/mcp/server.test.ts` calls `getLoans` through the assembled server backed by the real Pluggy client over a fake network, and pins a contract with no next-due-date field.
* `tests/mcp/tools/loans.test.ts` pins the kind mapping, the unknown-kind failure, CET `0` as absent, and the settled filter.
* `tests/core/loans.test.ts` pins the settled matrix.
* dependency-cruiser keeps `src/core/loan.ts` free of Pluggy imports.

## Pros and Cons of the Options

### A separate `LoanContract` behind `getLoans`; balances unchanged

* Good, because it follows the `getInvestments` precedent, which already left investments out of `Account`.
* Good, because it touches no shared tool, so it cannot conflict with the parallel work on transactions and recurring payments.
* Bad, because the owed figure §14.1 promised stays missing.

### `LOAN` accounts, as ADR 0001 §14.1 promised

* Good, because it is what the accepted record says, and `getAccounts`/`getBalance` would show debt with no new tool.
* Good, because `ACCOUNT_TYPES.loan` and `loanCents` already exist, so the balance side is half written.
* Bad, because an account has a balance and nothing else that matters for a loan: instalments, CET, rates and the contract's end would be dropped or bolted on.
* Bad, because the investment half of the same promise was already abandoned for a dedicated tool, so following it for loans alone would leave two models for one idea.

### `getLoans` plus an owed total in `getBalance` now

* Good, because it closes the §14.1 gap in one change, and every tool answers consistently about debt.
* Bad, because it changes another tool's contract, outside #28's scope, and needs its own decisions: whether unknown balances count, how a failed loans request affects a cash answer, whether an overdraft limit is owed money.

### Rejected alternatives for the rules inside the decision

Settled rule:

* Overdrafts are never settled, so they show whenever the contract exists. Good, because the user sees that a limit exists and what it costs. Bad, because an unused limit is noise for "how much do I owe?", and it is a special case by kind.
* Settled means `settlementDate` is in the past. Good, because it is an explicit field. Bad, because the probe could not confirm it is filled in on every paid-off contract, and the overdraft has it null while owing nothing.

Unknown `kind`:

* Map it to `"other"` and still return the contract. Good, because one new Pluggy value does not cost a connection all its loans. Bad, because it contradicts ADR 0001's "unrecognised = parse failure" rule and hides the change from everyone.
* Also treat `ADIANTAMENTO_A_DEPOSITANTES` and `CONTA_GARANTIDA` as overdraft. Good, because they are overdraft-like Open Finance types. Bad, because no evidence shows them on this connector.

Next due date:

* Project it as `firstInstallmentDueDate` plus periodicity times paid instalments, marked as projected. Good, because it meets the issue's "next due date" wording on long contracts without waiting on Pluggy. Bad, because grace periods and balloon payments break it, and it would be the server's guess presented next to the bank's facts.

CET and rates:

* Pass the raw fractions through (`CET: 0.234567`) and document the scale in the description. Good, because there is no conversion to get wrong. Bad, because a model easily reads `0.2345` as 0.23%, and `0` would read as free credit.

## More Information

* Evidence and provider handling: `docs/plans/2026-12-13-get-loans-design.md`, which also holds the draft follow-up issue for the `getBalance` owed figure.
* Intake questions Q3, Q4, Q2/Q5 and Q7 of #28 are the source of the rejected alternatives.
* Revisit when Pluggy adds a next-instalment due date, or when the `getBalance` follow-up is taken up; that change gets its own record, superseding the "balances unchanged" part of this one.
