---
status: proposed
date: 2026-12-16
decision-makers: Marcus Xavier
---

# Keep interest and dividends in received rather than saved

## Context and Problem Statement

ADR-0013 counts money put into or taken out of Investimentos (`03000000`) as saved, not as spending or income. One subcategory is left out: interest and dividends (`03060000`). Across a year these are hundreds of small credits, mostly account yield and dividends. They count as `received` today, and ADR-0013 keeps them there.

Should they stay income, or count as part of the money the user set aside? This record states the question and the options. The choice is still open, and Marcus decides it.

## Decision Drivers

* `received` should mean new money coming in.
* `saved.withdrawn` should mean money the user took back out of savings.
* Every extra field is one more thing the agent has to explain.

## Considered Options

* Keep them in `received` (current behaviour)
* Move them into `saved`
* Report them as a separate `earned` figure

## Decision Outcome

Open. Until decided, interest and dividends count as `received` (ADR-0013).

### Consequences

* Good, because nothing changes for users until the question is settled.
* Bad, because a user who thinks of yield as part of their savings sees it as income instead.

## Pros and Cons of the Options

### Keep them in `received`

* Good, because they are new money, like a salary, and that is what `received` means.
* Good, because it is what the tools do today.
* Bad, because yield that is reinvested automatically never sits in the account as spendable money, yet still reads as income.

### Move them into `saved`

* Good, because they are returns on money already set aside, and are often reinvested automatically.
* Bad, because `received` would understate income.
* Bad, because a positive amount in `saved` is a withdrawal, so returns would be mixed with money the user took out.

### A separate `earned` figure

* Good, because it is the most precise: income stays income, withdrawals stay withdrawals, and yield is visible on its own.
* Bad, because it adds one more field to every group and period, and one more thing for the agent to explain.
