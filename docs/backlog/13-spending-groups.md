# [BE] Add spending groups: saved matches with an optional monthly limit, a status check for all of them, and server instructions

**Type:** Story
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#45](https://github.com/MarcusXavierr/cata-centavo/issues/45)
**Status:** created
**Size:** 3–4 days
**Depends on:** [#48](https://github.com/MarcusXavierr/cata-centavo/issues/48)

## Goal

Let the agent save "which transactions count" under a name, such as delivery, Uber and 99, or the car, optionally with a monthly limit, and check every saved group in one call, so a daily check in the user's assistant can warn when spending runs high.

## Context

Once an agent has tested a `match` with the preview, re-deriving it every time is wasteful and drifts: the next session writes a slightly different regex and the numbers stop being comparable month to month. A spending group stores the tested `match` in `data.db` (user data, like closing days, so it survives cache rebuilds) and evaluates it the same way every time. A limit is optional on purpose: "how much goes to the car" is as common as "keep delivery under R$ 300", and calling the concept a budget would hide the first use from an agent that only reads tool names. The server reports, and the agent decides whether to notify. Remembering what was already notified stays with the caller, so the server keeps no record of who read what.

## Where to look

`setClosingDay` / `listClosingDays` / `deleteClosingDay` (`src/storage/closing-days.ts`, `src/mcp/tools/closing-days.ts`) are the shape to copy, including the entry in `DATA_MIGRATIONS`. The server is built in `createServer` (`src/mcp/server.ts`), which passes no `instructions` today.

## What needs to happen

- **Catalog.** `saveSpendingGroup` (name, purpose written by the agent, `match`, optional monthly limit), `updateSpendingGroup` (any field; the id is stable), `deleteSpendingGroup` and `listSpendingGroups` (no computation, cheap to call before creating). An update that changes the `match` returns the last months' totals before and after.
- **No duplicates.** Names are unique ignoring case and accents. `saveSpendingGroup` evaluates the new `match` over recent months and, when most of its rows already belong to an existing group, answers with that group's name and the overlap instead of creating; `force: true` creates anyway, since some overlap is legitimate (delivery inside food).
- **`getSpendingGroupsStatus`.** Evaluates every group, or the named ones, for a month (default current), ordered most urgent first. With a limit: spent, limit, percentage, remaining, linear projection to month end, and a status of `ok`, `approaching`, `projected_over` or `over`. Without a limit: spent against the average of the previous three months. Every group carries the date its data runs through, the stale connections that affect it, and the number of rows matched.
- **Groups as a filter.** `listTransactions`, `summarizeTransactions` and `compareSpending` accept `group: "<name>"`, resolved to the saved `match`.
- **Server instructions.** Set the MCP `instructions` text: a few short paragraphs, not a manual, saying what the server answers, the money conventions (amounts in reais, self-transfers and card bill payments are not spending, data can trail by days), and the spending-group workflow (list before creating, preview before saving, `getSpendingGroupsStatus` for limits and periodic checks).

## Acceptance criteria

* A group saved with a `match` reports the same monthly total as `summarizeTransactions` with that `match`, and survives a cache rebuild.
* Saving a second group whose rows are mostly another group's returns that group's name and the overlap, and creates nothing without `force`.
* With R$ 254 spent of a R$ 300 limit on the 20th, the status reads `approaching` with a projection above R$ 300; a group without a limit is compared with its three-month average; a group fed by a stale connection says so.
* The server's `instructions` reach the client at initialize and stay under about 250 words.
