# [BE] Add a listRecurringPayments tool that detects subscriptions and fixed bills from the cache

**Type:** Story
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#30](https://github.com/MarcusXavierr/cata-centavo/issues/30)
**Status:** created
**Size:** 2–3 days

## Goal

Answer "which subscriptions am I paying?" and "did Spotify go up?" by detecting recurring charges and income locally.

## Context

Pluggy has a recurring-payments endpoint, but it returns `403 NOT_AUTHORIZED` on every connection here and needs a support request to enable ([probe](../research/2026-12-13-new-endpoints-probe.md)). The cache already holds a year of rows with normalized descriptions, counterparty documents and amounts, which is enough to detect the pattern ourselves and keeps the feature working regardless of plan, in line with how the PRD treats enrichment as something that can disappear.

## What needs to happen

A pure detector in `src/core/` that groups rows by counterparty document, falling back to normalized description, and flags groups with a regular cadence (monthly, yearly, weekly) and a stable amount. Instalment rows are excluded, since `listInstalmentPlans` already owns them. The tool reports per recurrence: name, cadence, typical amount, last and expected next date, the occurrence ids, and whether the latest amount differs from the typical one. Credits (salary) are reported separately from debits.

## Acceptance criteria

* A monthly streaming charge seen for six months is reported as monthly with its typical amount and next expected date.
* A price increase shows both the previous and the current amount.
* Instalment purchases and one-off charges at the same merchant are not reported as recurring.
* Detection runs over the cache only, with no Pluggy call.
