# listInvestmentTransactions tool design

Issue: #29. Decision record: [ADR 0007](../adr/0007-investment-history-includes-withdrawn-positions.md). Plan: [2026-12-14-investment-transactions-plan.md](2026-12-14-investment-transactions-plan.md).

## Purpose

`getInvestments` says what a position is worth now, not how it got there. `listInvestmentTransactions` answers "how much did I put into CDBs this year?" and "how much income tax was withheld on my redemptions?" from the movements Pluggy reports per position (`GET /investments/{id}/transactions`). Pluggy has no history at all for stocks and treasury bonds, so the tool names those positions instead of letting a sum read "R$ 0 in stocks".

## Public tool

Input:

```ts
{
  connectionId?: string,                          // one configured connection; unconfigured → isError before any request
  from?: "YYYY-MM-DD",                            // inclusive; open when absent
  to?: "YYYY-MM-DD",                              // inclusive; open when absent; from > to → isError
  type?: "buy" | "sell" | "tax" | "transfer",
  limit?: number,                                 // 1..100, default 100
  cursor?: string                                 // from the previous page; bound to the filter above
}
```

Output:

```ts
{
  movements: [{
    id, date,                 // date is YYYY-MM-DD
    type,                     // "buy" | "sell" | "tax" | "transfer"
    gross,                    // decimal string, always positive; direction comes from type
    net?,                     // what reached the account; absent when the bank did not report it
    incomeTax?, iof?,         // absent when null or zero
    description?,             // the bank's text, when it sent one
    currency,                 // the position's currency
    positionId, positionName, positionType, subtype?,
    connectionId, institution
  }],
  totals: [{
    currency, type, count,
    gross, incomeTax, iof,    // decimal strings; an absent fee counts as 0
    net?,                     // only when every movement in the group reported one
    netMissing?               // otherwise, how many did not
  }],
  totalMovements,             // movements the filter selects, across every page
  hasMore,
  nextCursor?,                // absent on the last page
  noHistoryFromBank: [{ positionId, name, type, subtype?, connectionId, institution, withdrawn? }],
  unavailable: [{ connectionId, kind, message }]
}
```

Omission rules: the response goes through `prune`, which strips only `null`/`undefined`. Absence means unknown, never zero. A total's `incomeTax: "0.00"` is a real zero: it sums the movements of that group.

Order: `date` descending, then `positionId`, then movement `id`. The order is total, so the keyset cursor `(date, positionId, id)` resumes it exactly. The cursor also carries a sha256 fingerprint of `{ connectionId, from, to, type }`; reusing it under another filter is refused with "cursor does not match this filter".

Totals: per currency (ascending) and type (`buy`, `sell`, `tax`, `transfer`), over every movement the filter selects, not only the page. Every page of one filter reports the same totals. Groups with no movement are not emitted. A `net` is never derived from gross and fees.

`noHistoryFromBank`: the positions whose whole history is empty, held or withdrawn, regardless of the filter. A position with movements outside the range is not listed: its zero inside the range is real. Withdrawn positions carry `withdrawn: true`. Sorted by connection, name and position id.

## Domain boundary

- `src/core/investment-movement.ts`: `InvestmentMovement`, `InvestmentHistory`, the movement type union and its order. Money in integer cents, no Pluggy words.
- `src/core/investment-history.ts`: `collectInvestmentHistory` (`Promise.allSettled`; only a rejection is unavailable, an empty list is healthy), `flattenMovements`, `filterMovements`, `compareMovements`, `summarizeMovements`, `positionsWithoutHistory`.
- `Bank.getInvestmentHistory(connectionId)` in `src/core/contracts.ts`: every position, fully withdrawn ones included, with its whole history.
- `src/pluggy/investment-transaction-wire.ts` (schema) and `src/pluggy/investment-transaction-mapper.ts` (translation). `isFullyWithdrawn` in `mapper.ts` is shared with `getInvestments`.
- `src/pluggy/client.ts` `createInvestmentHistoryWalker`: item and position list in parallel, then one `walkOffsetPages` per position, all in parallel.
- `src/mcp/investment-movement-cursor.ts`, `src/mcp/tools/investment-transactions.ts` and `investment-transactions-format.ts`: validation, filter, sort, totals, paging, formatting.

## Provider handling

Evidence: a shape probe of 2026-12-13 against the author's five connections, 54 positions, recording counts and kinds only, no values.

- Every position answered 200. Movements came back for 26 of 27 CDBs and for the one fund. Every stock (20) and treasury position (6) was empty.
- 10 of the 27 CDBs with history are `TOTAL_WITHDRAWAL` with balance and amount `0`, so `getInvestments` never sees them. They carry a large share of the SELL rows. ADR 0007 records why this tool walks them.
- The envelope is the usual offset one (`page`, `total`, `totalPages`, `results`), with `totalPages = 1` everywhere at `pageSize = 500`. The walker still follows `totalPages`. Range filtering happens locally after the full history is fetched, which keeps one request shape per position and lets the no-history check see the whole history.
- Rows carry no `investmentId`; the position id comes from the request path.
- `type` was BUY on 25 rows and SELL on 30. Pluggy's type set is BUY, SELL, TAX and TRANSFER: there is no interest or amortization type. Anything else, null included, is a `ResponseShapeError`.
- `amount` is never negative, and direction comes from `type`. On every SELL `netAmount` is below `amount`, and `amount - netAmount` equals the sum of the non-null expenses on all 51 rows that have a net. So `amount` is the gross and `netAmount` the net.
- `netAmount` is null on 4 BUY rows; `expenses` is null on 1 of them.
- `iof` is `0`, not null, on 33 rows and `incomeTax` is `0` on 2. A fee is reported only when it is non-null and non-zero.
- Only `incomeTax` and `iof` were ever populated. The other expense keys, including an undeclared `iofProvision`, were null on every row and are not read.
- `date` is midnight UTC on 49 rows and `T03:00:00Z` (midnight in Brasília) on 6. The UTC day is the calendar day in both cases. `tradeDate` fell on the same day on all 55 rows and is not exposed.
- `description` was a string on 6 BUY rows and null elsewhere; it is passed through when present.
- Nullability follows the probe: fields null in at least one row are nullable (`netAmount`, `description`, `expenses`, `expenses.incomeTax`, `expenses.iof`); `id`, `date` and `amount` are required. `type` is a nullable string so the mapper can name the rejected value.

## Request cost

Per connection and call: 1 `/items` + 1 `/investments` page + 1 `/investments/{id}/transactions` per position. That was about 65 requests on the author's wallet. Every request goes through the transport's limiter (360 per minute), so back-to-back calls queue rather than fail. There is no cache.

## Failure behaviour

- One connection failing (HTTP error on any of its requests, a bad shape, an unknown type, one failed position): listed in `unavailable` with the kind `toFailure` assigns, and nothing from it is returned. The other connections' movements, totals and no-history list still return.
- Every selected connection failing: `isError` content, "no investment history could be collected".
- Unconfigured `connectionId`, invalid input (`from > to`, a malformed date, `limit` outside 1..100, an unknown type), a malformed cursor or a cursor from another filter, configuration problems: `isError` content before any provider request.
- Page metadata that disagrees, or a repeated movement id: `ResponseShapeError` from `walkOffsetPages`, attributed as `investment transactions <positionId>: …`.

## Non-goals

- No interest or amortization movements (Pluggy has none).
- No `tradeDate`, `quantity` or `value`.
- No expense keys other than `incomeTax` and `iof`.
- No cache.
- No partial failure per position: a failed position costs its connection.

## Risks

- Request cost: a large broker account makes one call slow, because it pays one request per position behind the limiter.
- One row, whole connection: an unseen or null `type`, or one failing position, hides every movement on that connection until a fix ships. It is visible in `unavailable`, never silent.
- Schema from one wallet: `amount` and `date` are required because every probed row had them. Another institution that omits them shows up as `bad-response` for that connection.
- `getInvestments` and this tool disagree about which positions exist, by design (ADR 0007).
