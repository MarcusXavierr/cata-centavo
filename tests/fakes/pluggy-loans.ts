import { readFileSync } from "node:fs";

import type { Source } from "../../src/mcp/source.ts";
import { createPluggyClient } from "../../src/pluggy/client.ts";
import { toFailure } from "../../src/pluggy/errors.ts";
import { fakeFetch, fakeJwt, json, type FakeFetch } from "./fake-fetch.ts";
import { fakeLogger } from "./fake-logger.ts";
import { fakeSource } from "./fake-source.ts";
import { fixedClock } from "./fixed-clock.ts";

/** One wire contract from `GET /loans`, as the synthetic fixture holds it. */
export type WireLoanRow = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly payments: Readonly<Record<string, unknown>>;
  readonly installments: Readonly<Record<string, unknown>>;
};

type LoansPage = { readonly results: readonly [WireLoanRow, WireLoanRow, WireLoanRow] };

const PAGE = JSON.parse(readFileSync(new URL("../fixtures/loans-page.json", import.meta.url), "utf8")) as LoansPage;

/** The fixture's three contracts: a paid-off loan, an open loan and an unused overdraft. */
export const [SETTLED_LOAN, ACTIVE_LOAN, OVERDRAFT] = PAGE.results;

/** What a test may change on a fixture contract, by its wire key. */
export type LoanOverrides = {
  readonly id?: string;
  readonly type?: string;
  readonly kind?: string;
  readonly CET?: number;
  readonly dueDate?: string;
  readonly outstanding?: number | null;
  readonly dueInstallments?: number;
  readonly pastDueInstallments?: number;
};

/** A fixture contract with the named wire fields replaced. */
export function loanRow(base: WireLoanRow, overrides: LoanOverrides = {}): WireLoanRow {
  const { outstanding, dueInstallments, pastDueInstallments, ...topLevel } = overrides;
  let payments = base.payments;
  if (outstanding !== undefined) {
    payments = { ...payments, contractOutstandingBalance: outstanding };
  }
  let installments = base.installments;
  if (dueInstallments !== undefined) {
    installments = { ...installments, dueInstallments };
  }
  if (pastDueInstallments !== undefined) {
    installments = { ...installments, pastDueInstallments };
  }
  return { ...base, ...topLevel, payments, installments };
}

/** One `/loans` offset envelope. */
export function loansPage(results: readonly unknown[], page = 1, totalPages = 1): Record<string, unknown> {
  return { total: results.length * totalPages, totalPages, page, results };
}

/** Each connection's contracts, or the HTTP status its `/loans` request fails with. */
export type LoanNetwork = Readonly<Record<string, readonly WireLoanRow[] | number>>;

const NOW = new Date("2026-12-13T12:00:00.000Z");
const KEY_LIFETIME_MS = 2 * 60 * 60 * 1000;

function respond(network: LoanNetwork, url: URL): Response {
  const item = /^\/items\/(.+)$/.exec(url.pathname);
  if (item !== null) {
    return json({
      id: item[1],
      connector: { id: 200, name: "Nubank" },
      status: "UPDATED",
      executionStatus: "SUCCESS",
      lastUpdatedAt: "2026-12-12T09:00:00.000Z",
      consecutiveFailedLoginAttempts: 0,
    });
  }
  const answer = network[url.searchParams.get("itemId") ?? ""];
  if (url.pathname !== "/loans" || answer === undefined) {
    return json({ message: "not found" }, 404);
  }
  if (typeof answer === "number") {
    return json({ message: "unavailable" }, answer);
  }
  return json(loansPage(answer));
}

/**
 * A ready MCP source whose bank is the real Pluggy client, so the whole adapter
 * runs and only the network is faked. Every key of `network` is a configured
 * connection.
 */
export function pluggyLoanSource(network: LoanNetwork): { readonly source: Extract<Source, { readonly ok: true }>; readonly fetch: FakeFetch } {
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

/** The `/loans` request paths, in the order they were sent. */
export function loanRequests(fetch: FakeFetch): readonly string[] {
  return fetch.requests
    .map((request) => new URL(request.url))
    .filter((url) => url.pathname === "/loans")
    .map((url) => `${url.pathname}${url.search}`);
}
