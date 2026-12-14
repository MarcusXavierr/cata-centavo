import { readFileSync } from "node:fs";

import type { Source } from "../../src/mcp/source.ts";
import { createPluggyClient } from "../../src/pluggy/client.ts";
import { toFailure } from "../../src/pluggy/errors.ts";
import { fakeFetch, fakeJwt, json, type FakeFetch } from "./fake-fetch.ts";
import { fakeLogger } from "./fake-logger.ts";
import { fakeSource } from "./fake-source.ts";
import { fixedClock } from "./fixed-clock.ts";

/** One wire row, a position from `GET /investments` or a movement from its `/transactions`. */
export type WireRow = Readonly<Record<string, unknown>> & { readonly id: string };

/** A position's movements, or the HTTP status its `/transactions` request fails with. */
export type HistoryAnswer = readonly WireRow[] | number;

/** What one connection serves: its positions and, per position id, its history. */
export type ConnectionHistory = {
  readonly positions: readonly WireRow[];
  readonly transactions: Readonly<Record<string, HistoryAnswer>>;
};

/** Every configured connection and what it serves. */
export type InvestmentNetwork = Readonly<Record<string, ConnectionHistory>>;

const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/investment-history.json", import.meta.url), "utf8"),
) as ConnectionHistory & { readonly positions: readonly [WireRow, WireRow, WireRow, WireRow, WireRow] };

/**
 * The fixture's five positions: a held CDB, a fully withdrawn CDB, a held fund,
 * a held stock with no movements and a fully withdrawn treasury bond with none.
 */
export const [HELD_CDB, WITHDRAWN_CDB, HELD_FUND, HELD_STOCK, WITHDRAWN_TREASURY] = FIXTURE.positions;

function movementsOf<Rows extends readonly WireRow[]>(position: WireRow): Rows {
  return FIXTURE.transactions[position.id] as Rows;
}

/** The fixture's movements: a BUY and a SELL on each CDB, one BUY on the fund. */
export const [HELD_CDB_BUY, HELD_CDB_SELL] = movementsOf<readonly [WireRow, WireRow]>(HELD_CDB);
export const [WITHDRAWN_CDB_BUY, WITHDRAWN_CDB_SELL] = movementsOf<readonly [WireRow, WireRow]>(WITHDRAWN_CDB);
export const [HELD_FUND_BUY] = movementsOf<readonly [WireRow]>(HELD_FUND);

/** The synthetic fixture, unchanged. */
export function investmentHistory(): ConnectionHistory {
  return { positions: FIXTURE.positions, transactions: FIXTURE.transactions };
}

/**
 * The fixture with every position id prefixed, so two connections can serve it
 * side by side: `/investments/{id}/transactions` carries no connection.
 */
export function prefixedHistory(prefix: string, history: ConnectionHistory = investmentHistory()): ConnectionHistory {
  return {
    positions: history.positions.map((position) => ({ ...position, id: `${prefix}${position.id}` })),
    transactions: Object.fromEntries(
      Object.entries(history.transactions).map(([id, answer]) => [`${prefix}${id}`, answer]),
    ),
  };
}

/** A copy of `history` with one position's answer replaced. */
export function withAnswer(history: ConnectionHistory, positionId: string, answer: HistoryAnswer): ConnectionHistory {
  return { ...history, transactions: { ...history.transactions, [positionId]: answer } };
}

/** A fixture movement with top-level wire keys replaced. */
export function movementRow(base: WireRow, overrides: Readonly<Record<string, unknown>>): WireRow {
  return { ...base, ...overrides };
}

/** One offset envelope. */
export function historyPage(results: readonly unknown[], page = 1, totalPages = 1): Record<string, unknown> {
  return { total: results.length * totalPages, totalPages, page, results };
}

const NOW = new Date("2026-12-14T12:00:00.000Z");
const KEY_LIFETIME_MS = 2 * 60 * 60 * 1000;
const TRANSACTIONS_PATH = /^\/investments\/([^/]+)\/transactions$/u;

function itemResponse(id: string): Response {
  return json({
    id,
    connector: { id: 200, name: "Nubank" },
    status: "UPDATED",
    executionStatus: "SUCCESS",
    lastUpdatedAt: "2026-12-13T09:00:00.000Z",
    consecutiveFailedLoginAttempts: 0,
  });
}

function answerFor(answer: HistoryAnswer | undefined): Response {
  if (answer === undefined) {
    return json({ message: "not found" }, 404);
  }
  if (typeof answer === "number") {
    return json({ message: "unavailable" }, answer);
  }
  return json(historyPage(answer));
}

function respond(network: InvestmentNetwork, url: URL): Response {
  const item = /^\/items\/(.+)$/u.exec(url.pathname);
  if (item !== null) {
    return itemResponse(decodeURIComponent(item[1] ?? ""));
  }
  if (url.pathname === "/investments") {
    const positions = network[url.searchParams.get("itemId") ?? ""]?.positions;
    return answerFor(positions);
  }
  const history = TRANSACTIONS_PATH.exec(url.pathname);
  if (history !== null) {
    const positionId = decodeURIComponent(history[1] ?? "");
    const owner = Object.values(network).find((connection) => positionId in connection.transactions);
    return answerFor(owner?.transactions[positionId]);
  }
  return json({ message: "not found" }, 404);
}

/**
 * A ready MCP source whose bank is the real Pluggy client, so the whole adapter
 * runs and only the network is faked. Every key of `network` is a configured
 * connection.
 */
export function pluggyInvestmentSource(network: InvestmentNetwork): {
  readonly source: Extract<Source, { readonly ok: true }>;
  readonly fetch: FakeFetch;
} {
  const fetch = fakeFetch((request) => {
    if (request.url.endsWith("/auth")) {
      return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
    }
    return respond(network, new URL(request.url));
  });
  const bank = createPluggyClient({
    credentials: { clientId: "client-id", clientSecret: "client-secret" },
    clock: fixedClock(NOW),
    fetch,
    baseUrl: "https://api.test",
    sleep: async () => {},
    log: fakeLogger(),
  });
  const { reader, writer } = fakeSource();
  return { source: { ok: true, connections: Object.keys(network), bank, toFailure, reader, writer }, fetch };
}

/** Path and query of every `/investments/{id}/transactions` request, in the order sent. */
export function investmentTransactionRequests(fetch: FakeFetch): readonly string[] {
  return fetch.requests
    .map((request) => new URL(request.url))
    .filter((url) => TRANSACTIONS_PATH.test(url.pathname))
    .map((url) => `${url.pathname}${url.search}`);
}

/** Path and query of every `/investments?itemId=` request, in the order sent. */
export function investmentListRequests(fetch: FakeFetch): readonly string[] {
  return fetch.requests
    .map((request) => new URL(request.url))
    .filter((url) => url.pathname === "/investments")
    .map((url) => `${url.pathname}${url.search}`);
}
