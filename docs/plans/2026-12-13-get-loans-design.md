# getLoans tool design

Issue: #28. Decision record: [ADR 0004](../adr/0004-loans-are-contracts-not-accounts.md). Plan: [2026-12-13-get-loans-plan.md](2026-12-13-get-loans-plan.md).

## Purpose

No tool can see loans today, and loans are where the expensive debt is. `getLoans` answers "how much do I owe, on what, and how much is the next payment?" It lists the loan, financing and overdraft contracts Pluggy returns from `GET /loans?itemId=` for each configured connection, with outstanding balances totalled per currency.

## Public tool

Input:

```ts
{
  connectionId?: string,      // one configured connection; unconfigured → isError before any request
  includeSettled?: boolean    // default false
}
```

No cursor. A person holds a handful of contracts; a page walk with its own tests would be code with no reader.

Output:

```ts
{
  contracts: [{
    id, connectionId, institution,
    product,                  // productName
    productType,              // Pluggy's raw `type`, e.g. CREDITO_PESSOAL_SEM_CONSIGNACAO
    kind,                     // "loan" | "financing" | "invoiceFinancing" | "overdraft"
    currency,
    contractAmount,           // decimal string
    outstanding?,             // decimal string; absent when the bank did not report it
    nextInstalmentAmount?,    // decimal string; absent when null
    contractDueDate,          // YYYY-MM-DD, the contract's final date
    balanceUpdatedAt?,        // ISO timestamp; absent when null
    instalments: { total, paid, remaining, overdue },
    cetAnnualPercent?,        // "23.4567"; absent when the bank reported 0
    effectiveRate?            // { periodicity, fixedPercent, indexer } from the EFFECTIVE entry
  }],
  totals: [{ currency, outstanding }],   // only visible contracts with a known balance
  totalContracts,                        // visible contracts
  unavailable: [{ connectionId, kind, message }]
}
```

Omission rules: every field goes through `prune`, which strips only `null`/`undefined`. Absence means unknown; a real `0` survives (`outstanding: "0.00"` on a settled contract shown with `includeSettled`).

Order: `contractDueDate` ascending, then `id`. The issue asked for "next due date", which the bank does not send (see below), so the contract end date stands in. The tool description says "ordered by contract end date".

Settled filter: a contract is settled when its outstanding balance is exactly `0` and it has no due and no overdue instalments. An unknown (`null`) balance is never settled. The unused overdraft therefore stays hidden by default.

## Domain boundary

- `src/core/loan.ts`: `LoanContract`, `LOAN_KINDS`/`LoanKind`. Money in integer cents, rates as percent strings, no Pluggy words.
- `src/core/loans.ts`: `collectLoans` (`Promise.allSettled`; only a rejection is unavailable, an empty list is healthy), `isSettled`, `sortLoans`, `summarizeLoans`.
- `Bank.getLoans(connectionId)` in `src/core/contracts.ts`.
- `src/pluggy/loan-wire.ts` (schema), `src/pluggy/loan-mapper.ts` (translation), `src/pluggy/offset-pages.ts` (`walkOffsetPages`, shared with investments and with #29).
- `src/mcp/tools/loans.ts`: input validation, filter, sort, totals, formatting.

## Provider handling

Evidence: a shape probe of 2026-12-13 against the author's wallet, recording only key names, types and numeric scale (no values). Five connections; three contracts on two of them; connections with no loans answer `total 0, totalPages 1`.

- No field reports the next instalment's due date. The date fields are `dueDate` (contract end), `firstInstallmentDueDate` (null on the overdraft) and `installments.balloonPayments[].dueDate` (overdraft only). Projecting a date from `firstInstallmentDueDate` plus periodicity would break on grace periods and balloon payments, and the project does not publish guesses. So the tool reports `contractDueDate` and `nextInstalmentAmount` and leaves the next date out (option C of the intake).
- `CET` is a fraction with 6 decimals (`1` = 100%), and integer `0` on the overdraft. `0` means "not reported", so `cetAnnualPercent` is omitted.
- The `EFFECTIVE` `interestRates[].preFixedRate` is also a fraction. CET and the effective rate share one conversion, `fractionToPercent`, a decimal-point shift on the digit string (no float arithmetic).
- Risk: the overdraft carries only a `NOMINAL` entry, on a different scale (1..100, 5 decimals). `NOMINAL` is ignored, so nothing reads it today. An `EFFECTIVE` entry on that scale would be reported 100× too high, silently.
- Money arrives with 2 to 4 decimals (`nextInstallmentAmount` and `paidAmount` have 4). Everything goes through `toCents`, half away from zero.
- On the open loan `contractRemainingNumber` is `0` while `dueInstallments` is positive, so "remaining" comes from `dueInstallments`.
- `kind` lies: the overdraft arrives as `kind: LOAN, type: CHEQUE_ESPECIAL`. Mapping: `overdraft` when `type === "CHEQUE_ESPECIAL"` or `kind === "UNARRANGED_ACCOUNT_OVERDRAFT"`, otherwise by `kind`. A `kind` outside Pluggy's four values is a `ResponseShapeError`.
- `taxPeriodicity` is a 6-character string with no evidence of its value set, so it passes through as an opaque `periodicity`.
- Nullability: fields null in at least one sample are nullable (`nextInstallmentAmount`, `payments.contractOutstandingBalanceUpdatedAt`; `settlementDate`, `firstInstallmentDueDate`, `postFixedRate` are not read). `payments.contractOutstandingBalance` is also nullable, because the domain keeps "unknown balance" as a state (never settled, left out of totals). Everything else is required; a bank that breaks that makes its connection `unavailable` with `bad-response`.

## Failure behaviour

- One connection failing (HTTP error, bad shape, unknown kind): listed in `unavailable` with the kind `toFailure` assigns; the other connections' contracts and totals still return.
- Every selected connection failing: `isError` content, "no loan data could be collected".
- Unconfigured `connectionId`, invalid input, configuration problems: `isError` content before any provider request.
- Page metadata that disagrees, or a repeated id: `ResponseShapeError` from `walkOffsetPages`, attributed as `loans <connectionId>: page N …`.

Totals skip contracts whose outstanding balance is unknown. The fixed totals shape has no field saying so; the contract's missing `outstanding` is the only signal.

## Non-goals

- No projected next due date.
- No `totalRemainingAmount` (it is the sum of future instalments including interest, not the payoff amount, and would be read as "what I owe").
- No early-payoff simulation.
- No `payments.releases[]` history.

## Gap: loans are not in `getBalance`/`getAccounts`

ADR 0001 §14.1 promised that `getAccounts` would merge `/loans` as `LOAN` accounts and that `getBalance` would report an owed total. It never happened: `toAccountType` rejects anything but `BANK`/`CREDIT`, `client.getAccounts` never calls `/loans`, and `ACCOUNT_TYPES.loan` plus `balance.ts`'s `loanCents`/`hasLoans` are dead code. ADR 0004 records why a loan is a contract, not an account, and that `getBalance` keeps excluding loans until a follow-up decides how to report an owed figure.

### Draft follow-up issue (not created)

**Title:** [BE] Report owed totals in getBalance from loan contracts, and drop the dead LOAN account type

**Goal:** `getBalance` answers "how much do I owe on loans?" next to cash and credit used, without pretending a loan is an account.

**Context:** ADR 0004 exposes loans as `LoanContract` through `getLoans`. ADR 0001 §14.1 still describes `LOAN` accounts and an owed figure that never shipped; `ACCOUNT_TYPES.loan`, `loanCents` and `hasLoans` are unreachable.

**Acceptance criteria:**
- `getBalance` reports a separately labelled owed figure per currency, summed from `collectLoans` outstanding balances, excluding unknown balances.
- A connection whose loans fail is reported as unavailable for that figure, without hiding cash.
- `ACCOUNT_TYPES.loan`, `loanCents` and `hasLoans` are removed, or replaced by the new figure.
- A new ADR records the decision and supersedes the relevant part of ADR 0004's "getBalance keeps excluding loans".
