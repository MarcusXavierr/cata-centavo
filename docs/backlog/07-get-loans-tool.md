# [BE] Add a getLoans tool that lists personal loans, financing and overdraft contracts

**Type:** Story
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#28](https://github.com/MarcusXavierr/cata-centavo/issues/28)
**Status:** created
**Size:** 2–3 days

## Goal

Let an agent answer "how much do I owe and when is the next payment?" by exposing the loan contracts Pluggy returns from `GET /loans`.

## Context

Loans are invisible to every tool today, and they are where the expensive debt lives. The [new-endpoints probe](../research/2026-12-13-new-endpoints-probe.md) found three contracts across two connections (two personal loans, one overdraft limit), one of them due within a day, with CET (the annual total cost of credit, Custo Efetivo Total), rates, instalments and outstanding balance populated. The field evidence differs from the docs in two ways that matter: the overdraft comes back as `kind: LOAN` and is only recognisable by `type: CHEQUE_ESPECIAL`, and a CET of `0` means the bank did not report one.

## Where to look

`src/core/investments.ts` is the closest precedent: a per-connection fetch through `bank.getInvestments`, settled with `Promise.allSettled` so one failing connection doesn't sink the answer. The wire schema and mapper live in `src/pluggy/wire.ts` and `src/pluggy/mapper.ts`.

## What needs to happen

Fetch `/loans` per configured connection, map it to a domain type in cents, and expose it as a tool. Report per contract: product, kind (loan, financing, overdraft, derived from `type` where `kind` lies), contracted amount, outstanding balance, next instalment amount and due date, instalments paid/remaining/overdue, CET and effective rate. Settled contracts are hidden unless `includeSettled` is set. The README's tool list and "what it cannot see" section get updated.

## Acceptance criteria

* An open personal loan shows its outstanding balance, next due date and CET as the bank reported them.
* The overdraft contract is labelled as overdraft, not as a loan.
* A contract with CET `0` reports CET as unknown, never as 0%.
* A paid-off contract appears only with `includeSettled`, and a failing connection is reported without hiding the others.
