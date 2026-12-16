# [BE] Add spending groups: saved matches with an optional monthly limit, a status check for all of them, and server instructions

**Type:** Story
**Priority:** High
**Tracker:** GitHub
**Ticket:** [#45](https://github.com/MarcusXavierr/cata-centavo/issues/45)
**Status:** created
**Size:** 4–5 days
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
- **`getSpendingGroupsStatus`.** Evaluates every group, or the named ones, for a month (default current), ordered most urgent first. The server reports facts and never a linear projection: 85% spent by the 15th means nothing on its own when the month's spending is one purchase on the 5th, so deciding whether the month will end over the limit is left to the agent. Per group:
  - spent, the number of rows matched and the share of the largest one ("one purchase is 79% of the month"); with a limit, also limit, percentage, remaining and a `status` of `ok`, `approaching` (80% or more) or `over`;
  - **spent by this day in previous months**, for the last 3–6 months ("by the 15th of November: R$ 120");
  - **a projection from the group's own history**: spent so far plus what the group usually spends from today to month end (median, with min and max, over the same months), or `null` with the reason when there are fewer than three months of history;
  - **known charges still to come this month**: instalments (`listInstalmentPlans`) and recurring payments (`listRecurringPayments`) that match the group and haven't posted yet, summed separately from the estimate;
  - without a limit, spent against the average of the previous three months;
  - the date the data runs through and the stale connections that affect the group.
- **Card spending by purchase date.** Groups count card purchases on the day they were made, never by bill (`cardsBy: "date"`), so a delivery bought on 3 December counts in December whether paid by card or PIX, and "by this day last month" compares like with like. Bill totals remain `getBillSummary`'s job. The tool description says so.
- **Groups as a filter.** `listTransactions`, `summarizeTransactions` and `compareSpending` accept `group: "<name>"`, resolved to the saved `match`.
- **Server instructions.** Set the MCP `instructions` text: a few short paragraphs, not a manual, saying what the server answers, the money conventions (amounts in reais, self-transfers and card bill payments are not spending, data can trail by days), and the spending-group workflow (list before creating, preview before saving, `getSpendingGroupsStatus` for limits and periodic checks).

## Acceptance criteria

* A group saved with a `match` reports the same monthly total as `summarizeTransactions` with that `match` and `cardsBy: "date"`, and survives a cache rebuild.
* Saving a second group whose rows are mostly another group's returns that group's name and the overlap, and creates nothing without `force`.
* A group whose spending is one purchase early each month, at 85% on the 15th, reads `approaching` with a history-based projection near 85%; a group that spreads its spending across the month projects above its limit. No status is derived from a linear pace.
* A group with fewer than three months of history returns a `null` projection with the reason, and an instalment matching the group that hasn't posted yet appears under known charges, not in the estimate.
* The server's `instructions` reach the client at initialize and stay under about 250 words.

## Open question

Should the history-based projection leave out instalments and recurring payments, so `expected` can include `knownUpcoming` without counting a monthly instalment twice? Today they are kept apart and the agent combines them.

## Example response

Ids are opaque and stable across renames. Money and percentages follow `toDecimal` / `toPercent`; absent fields are pruned, so an unavailable projection is an object with a reason.

<details>
<summary><code>getSpendingGroupsStatus</code> on 2026-12-15 (illustrative)</summary>

```json
{
  "month": "2026-12",
  "asOf": "2026-12-15",
  "daysElapsed": 15,
  "daysInMonth": 31,
  "groups": [
    {
      "id": "grp_7f3a",
      "name": "Delivery",
      "purpose": "Delivery de comida, inclui iFood por PIX, exclui iFood Mercado",
      "spent": "254.00",
      "rows": 9,
      "largest": { "transactionId": "tx_91c2", "amount": "48.90", "sharePercent": "19.3" },
      "limit": { "amount": "300.00", "usedPercent": "84.7", "remaining": "46.00", "status": "approaching" },
      "byThisDay": [
        { "month": "2026-11", "spent": "120.00", "monthTotal": "310.00" },
        { "month": "2026-10", "spent": "145.50", "monthTotal": "298.40" },
        { "month": "2026-09", "spent": "98.00", "monthTotal": "260.10" }
      ],
      "projection": {
        "available": true, "basis": "median", "monthsUsed": 3,
        "usualRestOfMonth": "162.30", "expected": "416.30", "min": "416.10", "max": "444.00"
      },
      "knownUpcoming": { "total": "0.00", "items": [] },
      "dataThrough": [{ "connectionId": "conn_nubank", "through": "2026-12-14" }]
    },
    {
      "id": "grp_b210",
      "name": "Academia e suplementos",
      "purpose": "Mensalidade da academia e compra mensal de suplemento",
      "spent": "255.00",
      "rows": 2,
      "largest": { "transactionId": "tx_44aa", "amount": "190.00", "sharePercent": "74.5" },
      "limit": { "amount": "300.00", "usedPercent": "85.0", "remaining": "45.00", "status": "approaching" },
      "byThisDay": [
        { "month": "2026-11", "spent": "255.00", "monthTotal": "255.00" },
        { "month": "2026-10", "spent": "249.90", "monthTotal": "249.90" },
        { "month": "2026-09", "spent": "255.00", "monthTotal": "262.00" }
      ],
      "projection": {
        "available": true, "basis": "median", "monthsUsed": 3,
        "usualRestOfMonth": "0.00", "expected": "255.00", "min": "255.00", "max": "262.00"
      },
      "knownUpcoming": { "total": "0.00", "items": [] },
      "dataThrough": [{ "connectionId": "conn_nubank", "through": "2026-12-14" }]
    },
    {
      "id": "grp_c9d1",
      "name": "Carro",
      "purpose": "Combustível, estacionamento e a oficina do Zé (CNPJ)",
      "spent": "180.00",
      "rows": 4,
      "largest": { "transactionId": "tx_0b7e", "amount": "120.00", "sharePercent": "66.6" },
      "vsAverage": { "previousMonths": 3, "average": "390.00", "changePercent": "-53.8" },
      "byThisDay": [{ "month": "2026-11", "spent": "210.00", "monthTotal": "420.00" }],
      "projection": { "available": false, "reason": "only 1 month of history; at least 3 are needed" },
      "knownUpcoming": {
        "total": "89.90",
        "items": [{ "source": "instalment", "description": "PNEUS 03/04", "amount": "89.90", "expectedOn": "2026-12-20" }]
      },
      "staleConnections": [{ "connectionId": "conn_santander", "lastUpdatedAt": "2026-09-01", "reason": "no update in 105 days" }],
      "dataThrough": [
        { "connectionId": "conn_nubank", "through": "2026-12-14" },
        { "connectionId": "conn_santander", "through": "2026-08-31" }
      ]
    }
  ]
}
```

</details>

<details>
<summary>Response type</summary>

```ts
type Money = string;     // toDecimal: "254.00"
type Percent = string;   // toPercent: "84.7"

type SpendingGroupsStatus = {
  month: string;         // "YYYY-MM"
  asOf: string;          // São Paulo calendar day
  daysElapsed: number;
  daysInMonth: number;
  groups: GroupStatus[]; // over > approaching > ok > no limit
};

type GroupStatus = {
  id: string;            // opaque, stable across renames
  name: string;
  purpose: string;
  spent: Money;          // summarizeTransactions rules, cardsBy "date"
  rows: number;
  largest?: { transactionId: string; amount: Money; sharePercent: Percent };
  limit?: { amount: Money; usedPercent: Percent; remaining: Money; status: "ok" | "approaching" | "over" };
  vsAverage?: { previousMonths: number; average: Money; changePercent: Percent }; // only without a limit
  byThisDay: { month: string; spent: Money; monthTotal: Money }[];                // up to 6 months
  projection:
    | { available: true; basis: "median"; monthsUsed: number; usualRestOfMonth: Money; expected: Money; min: Money; max: Money }
    | { available: false; reason: string };
  knownUpcoming: {
    total: Money;
    items: { source: "instalment" | "recurring"; description: string; amount: Money; expectedOn: string }[];
  };
  staleConnections?: { connectionId: string; lastUpdatedAt: string; reason: string }[];
  dataThrough: { connectionId: string; through: string }[];
};
```

</details>
