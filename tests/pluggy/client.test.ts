import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Account } from "../../src/core/account.ts";
import { createPluggyClient } from "../../src/pluggy/client.ts";
import { RATE_LIMIT_RETRIES, type RateLimiter } from "../../src/pluggy/transport.ts";
import {
  AuthError,
  HttpError,
  NotFoundError,
  PluggyError,
  RateLimitError,
  ResponseShapeError,
  toFailure,
} from "../../src/pluggy/errors.ts";
import { fakeFetch, fakeJwt, json, type FakeFetch, type Handler } from "../fakes/fake-fetch.ts";
import { fixedClock, type FixedClock } from "../fakes/fixed-clock.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { ACTIVE_LOAN, loanRow, loansPage } from "../fakes/pluggy-loans.ts";
import { identityBody } from "../fakes/pluggy-identity.ts";
import { HELD_CDB_BUY, HELD_CDB_SELL, historyPage, movementRow } from "../fakes/pluggy-investments.ts";

const NOW = new Date("2026-07-25T12:00:00.000Z");
const ID = "aaaaaaaa-1111-2222-3333-444444444444";
const OTHER_ID = "bbbbbbbb-1111-2222-3333-444444444444";
const KEY_LIFETIME_MS = 2 * 60 * 60 * 1000;

const CREDENTIALS = { clientId: "client-id", clientSecret: "client-secret" };
const BASE_URL = "https://api.test";

function itemBody(id: string, overrides: Record<string, unknown> = {}): unknown {
  return {
    id,
    connector: { id: 200, name: "Nubank" },
    status: "UPDATED",
    executionStatus: "SUCCESS",
    lastUpdatedAt: "2026-07-25T09:00:00.000Z",
    consecutiveFailedLoginAttempts: 0,
    ...overrides,
  };
}

function accountBody(id: string, itemId = ID): unknown {
  return {
    id,
    itemId,
    type: "BANK",
    subtype: "CHECKING_ACCOUNT",
    name: `Account ${id}`,
    marketingName: null,
    balance: 123.45,
    currencyCode: "BRL",
    creditData: null,
  };
}

/** Answers auth, the item and a one-page `/accounts` with `results`. */
function accountsResponse(request: { url: string }, results: readonly unknown[]): Response {
  if (isAuth(request)) {
    return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
  }
  if (new URL(request.url).pathname === "/items/" + ID) {
    return json(itemBody(ID));
  }
  return json(accountPage(1, 1, results));
}

function accountPage(page: number, totalPages: number, results: readonly unknown[]): unknown {
  return { total: results.length * totalPages, totalPages, page, results };
}

function investmentBody(id: string, overrides: Record<string, unknown> = {}): unknown {
  return {
    id,
    name: `Investment ${id}`,
    balance: 123.45,
    currencyCode: "BRL",
    type: "FIXED_INCOME",
    subtype: null,
    quantity: null,
    amount: 123.45,
    status: "ACTIVE",
    ...overrides,
  };
}

function billPage(page: number, totalPages: number, results: readonly unknown[]): unknown {
  return { total: results.length * totalPages, totalPages, page, results };
}

function billBody(id: string, overrides: Record<string, unknown> = {}): unknown {
  return {
    id,
    accountId: TRANSACTION_ACCOUNT.id,
    billClosingDate: "2026-06-10T03:00:00.000Z",
    dueDate: "2026-06-15T03:00:00.000Z",
    totalAmount: 123.45,
    totalAmountCurrencyCode: null,
    minimumPaymentAmount: null,
    financeCharges: [],
    payments: [],
    ...overrides,
  };
}

function investmentPage(page: number, totalPages: number, results: readonly unknown[]): Record<string, unknown> {
  return { total: results.length * totalPages, totalPages, page, results };
}

function investmentResultsForPage(page: number): readonly unknown[] {
  if (page === 2) {
    return [investmentBody("withdrawn", { status: "TOTAL_WITHDRAWAL", balance: 0, amount: 0 })];
  }
  return [investmentBody(`investment-${page}`)];
}

function changedInvestmentTotal(requestedPage: number): unknown {
  if (requestedPage === 1) {
    return investmentPage(1, 2, [investmentBody("first")]);
  }
  return { ...investmentPage(2, 2, [investmentBody("second")]), total: 3 };
}

function changedInvestmentTotalPages(requestedPage: number): unknown {
  if (requestedPage === 1) {
    return investmentPage(1, 2, [investmentBody("first")]);
  }
  return { ...investmentPage(2, 3, [investmentBody("second")]), total: 2 };
}

function consentBody(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "consent-1",
    itemId: "inner-item-id-does-not-match",
    expiresAt: null,
    revokedAt: null,
    products: ["ACCOUNTS", "CREDIT_CARDS"],
    ...overrides,
  };
}

function consentPage(results: readonly unknown[]): unknown {
  return { total: results.length, totalPages: 1, page: 1, results };
}

function isAuth(request: { url: string }): boolean {
  return request.url.endsWith("/auth");
}

const TRANSACTION_ACCOUNT: Account = {
  id: "acc-card",
  connectionId: ID,
  institution: "Nubank",
  name: "Card",
  type: "CREDIT",
  subtype: "CREDIT_CARD",
  amountCents: 0,
  currency: "BRL",
  lastUpdatedAt: NOW,
  credit: null,
};

type TransactionPageCase = { readonly ids: readonly string[]; readonly next: string | null };

function transactionBody(id: string, accountId = TRANSACTION_ACCOUNT.id): unknown {
  return {
    id,
    accountId,
    date: "2026-06-20T03:00:00.000Z",
    description: `Transaction ${id}`,
    amount: 10,
    amountInAccountCurrency: null,
    currencyCode: "BRL",
    categoryId: "01000000",
    creditCardMetadata: null,
    paymentData: null,
  };
}

type PageResponder = Handler & { readonly urls: readonly string[] };

function pageResponder(pages: readonly TransactionPageCase[]): PageResponder {
  const urls: string[] = [];
  let pageIndex = 0;
  const responder: Handler = (request) => {
    if (isAuth(request)) {
      return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
    }

    urls.push(request.url);
    const page = pages[pageIndex];
    assert.ok(page, `missing synthetic page ${pageIndex}`);
    pageIndex += 1;
    return json({ results: page.ids.map((id) => transactionBody(id)), next: page.next });
  };

  return Object.assign(responder, { urls });
}

function endlessPageResponder(): Handler {
  let pageIndex = 0;
  return (request) => {
    if (isAuth(request)) {
      return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
    }

    const id = `transaction-${pageIndex}`;
    pageIndex += 1;
    return json({ results: [transactionBody(id)], next: `?after=${pageIndex}` });
  };
}

type Harness = {
  readonly client: ReturnType<typeof createPluggyClient>;
  readonly fetch: FakeFetch;
  readonly clock: FixedClock;
  readonly slept: readonly number[];
  readonly log: ReturnType<typeof fakeLogger>;
  authCount(): number;
};

/**
 * `sleep` is injected in every harness, never defaulted. The 429 backoff waits a
 * documented minute, and one test forgetting to replace it is two minutes of a
 * suite that looks hung rather than failed.
 */
type HarnessOptions = { readonly responder?: Handler; readonly limiter?: RateLimiter };
type HarnessArgument = Handler | HarnessOptions;

function harness(argument?: HarnessArgument): Harness {
  const clock = fixedClock(NOW);
  const slept: number[] = [];

  let responder: Handler | undefined;
  let limiter: RateLimiter | undefined;
  if (typeof argument === "function") {
    responder = argument;
  } else {
    responder = argument?.responder;
    limiter = argument?.limiter;
  }

  const fetch = fakeFetch(
    responder ??
      ((request) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(clock.now().getTime() + KEY_LIFETIME_MS)) });
        }
        return json(itemBody(ID));
      }),
  );
  const log = fakeLogger();

  const clientOptions = {
    credentials: CREDENTIALS,
    clock,
    fetch,
    baseUrl: BASE_URL,
    sleep: async (milliseconds: number) => {
      slept.push(milliseconds);
    },
    log,
  };
  if (limiter !== undefined) {
    Object.assign(clientOptions, { limiter });
  }
  const client = createPluggyClient(clientOptions);

  return {
    client,
    fetch,
    clock,
    slept,
    log,
    authCount: () => fetch.requests.filter(isAuth).length,
  };
}

describe("createPluggyClient", () => {
  const BILLS_WALK_CASES: readonly {
    readonly name: string;
    readonly totalPages: number;
    readonly perPage: number;
    readonly expected: number;
  }[] = [
    { name: "walks every page to totalPages", totalPages: 3, perPage: 5, expected: 15 },
    { name: "returns an empty list without error when the bank publishes none", totalPages: 1, perPage: 0, expected: 0 },
  ];

  for (const testCase of BILLS_WALK_CASES) {
    it(`getBills ${testCase.name}`, async () => {
      const { client, fetch } = harness((request) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }

        const url = new URL(request.url);
        assert.equal(url.pathname, "/bills");
        assert.equal(url.searchParams.get("accountId"), TRANSACTION_ACCOUNT.id);
        assert.equal(url.searchParams.get("pageSize"), "500");
        const page = Number(url.searchParams.get("page"));
        const results = Array.from({ length: testCase.perPage }, (_, index) => billBody(`bill-${page}-${index}`));
        return json(billPage(page, testCase.totalPages, results));
      });

      const bills = await client.getBills(TRANSACTION_ACCOUNT);

      assert.equal(bills.length, testCase.expected);
      assert.ok(bills.every((bill) => bill.currency === TRANSACTION_ACCOUNT.currency));
      const billRequests = fetch.requests.filter((request) => new URL(request.url).pathname === "/bills");
      assert.deepEqual(
        billRequests.map((request) => new URL(request.url).searchParams.get("page")),
        Array.from({ length: testCase.totalPages }, (_, index) => String(index + 1)),
      );
    });
  }

  it("getBills rejects a repeated bill id when the connector ignores page", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }

      const page = Number(new URL(request.url).searchParams.get("page"));
      return json(billPage(page, 2, [billBody("bill-repeated")]));
    });

    await assert.rejects(() => client.getBills(TRANSACTION_ACCOUNT), /already seen/iu);
  });

  it("getBills orders newest closing dates first and null closing dates last", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }

      return json(
        billPage(1, 1, [
          billBody("null-closing", { billClosingDate: null, dueDate: "2026-12-15T03:00:00.000Z" }),
          billBody("older", { billClosingDate: "2026-04-10T03:00:00.000Z" }),
          billBody("newer-earlier-due", { billClosingDate: "2026-06-10T03:00:00.000Z", dueDate: "2026-06-14T03:00:00.000Z" }),
          billBody("newer-later-due", { billClosingDate: "2026-06-10T03:00:00.000Z", dueDate: "2026-06-15T03:00:00.000Z" }),
        ]),
      );
    });

    const bills = await client.getBills(TRANSACTION_ACCOUNT);

    assert.deepEqual(
      bills.map((bill) => bill.id),
      ["newer-later-due", "newer-earlier-due", "older", "null-closing"],
    );
  });

  const WALK_CASES: readonly {
    readonly name: string;
    readonly pages: readonly TransactionPageCase[];
    readonly expected: number;
  }[] = [
    { name: "a single page", pages: [{ ids: ["a"], next: null }], expected: 1 },
    {
      name: "three pages",
      pages: [{ ids: ["a"], next: "?after=1" }, { ids: ["b"], next: "?after=2" }, { ids: ["c"], next: null }],
      expected: 3,
    },
    { name: "a short page that is not the last", pages: [{ ids: ["a"], next: "?after=1" }, { ids: ["b", "c"], next: null }], expected: 3 },
    { name: "an account with no transactions", pages: [{ ids: [], next: null }], expected: 0 },
  ];

  for (const { name, pages, expected } of WALK_CASES) {
    it(`the walk terminates only on next === null: ${name}`, async () => {
      const { client } = harness({ responder: pageResponder(pages), limiter: { acquire: async () => {} } });

      assert.equal((await client.getTransactions(TRANSACTION_ACCOUNT)).length, expected);
    });
  }

  it("the walk joins next as a query string, not a path", async () => {
    const responder = pageResponder([{ ids: ["a"], next: "?after=abc" }, { ids: ["b"], next: null }]);
    const { client } = harness({ responder, limiter: { acquire: async () => {} } });

    await client.getTransactions(TRANSACTION_ACCOUNT);
    assert.equal(
      responder.urls[0],
      `${BASE_URL}/v2/transactions?accountId=${encodeURIComponent(TRANSACTION_ACCOUNT.id)}`,
    );

    assert.equal(responder.urls[1], `${BASE_URL}/v2/transactions?after=abc`);
  });

  it("the walk fails when the cursor stops advancing", async () => {
    const { client } = harness({
      responder: pageResponder([{ ids: ["a"], next: "?after=1" }, { ids: ["b"], next: "?after=1" }]),
      limiter: { acquire: async () => {} },
    });

    await assert.rejects(() => client.getTransactions(TRANSACTION_ACCOUNT), /cursor/iu);
  });

  it("the walk fails when a page repeats ids already seen", async () => {
    const { client } = harness({
      responder: pageResponder([{ ids: ["a"], next: "?after=1" }, { ids: ["a"], next: "?after=2" }]),
      limiter: { acquire: async () => {} },
    });

    await assert.rejects(() => client.getTransactions(TRANSACTION_ACCOUNT), /already seen/iu);
  });

  it("the walk fails loudly on the hop cap instead of looping forever", async () => {
    const { client, fetch } = harness({ responder: endlessPageResponder(), limiter: { acquire: async () => {} } });

    await assert.rejects(() => client.getTransactions(TRANSACTION_ACCOUNT), /500/u);
    assert.equal(
      fetch.requests.filter((request) => new URL(request.url).pathname === "/v2/transactions").length,
      500,
    );
  });

  it("identifies the account when a transaction request fails", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ message: "temporarily unavailable" }, 500);
    });

    await assert.rejects(
      () => client.getTransactions(TRANSACTION_ACCOUNT),
      new RegExp(`transactions ${TRANSACTION_ACCOUNT.id}`),
    );
  });



  it("performs no I/O when constructed", () => {
    const { fetch } = harness();
    assert.equal(fetch.requests.length, 0);
  });

  it("authenticates, then sends the key on the item request", async () => {
    const { client, fetch } = harness();

    const connection = await client.getConnection(ID);

    const [auth, item] = fetch.requests;
    assert.equal(auth?.method, "POST");
    assert.equal(auth?.url, `${BASE_URL}/auth`);
    assert.equal(auth?.contentType, "application/json");
    assert.deepEqual(auth?.body, { clientId: "client-id", clientSecret: "client-secret" });
    assert.equal(auth?.apiKey, null, "credentials must not be sent as an API key");

    assert.equal(item?.method, "GET");
    assert.equal(item?.url, `${BASE_URL}/items/${ID}`);
    assert.match(item?.apiKey ?? "", /^ey/);

    assert.deepEqual(connection, {
      id: ID,
      institution: "Nubank",
      status: "UPDATED",
      executionStatus: "SUCCESS",
      lastUpdatedAt: new Date("2026-07-25T09:00:00.000Z"),
      parameter: null,
      warnings: [],
      failedLogins: 0,
    });
  });

  it("keeps a null lastUpdatedAt null instead of inventing a date", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(itemBody(ID, { lastUpdatedAt: null }));
    });

    assert.equal((await client.getConnection(ID)).lastUpdatedAt, null);
  });

  it("follows every page to the reported totalPages", async () => {
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }

      const url = new URL(request.url);
      if (url.pathname === "/items/" + ID) {
        return json(itemBody(ID));
      }

      const page = url.searchParams.get("page");
      return json(accountPage(Number(page), 2, [accountBody(`account-${page}`)]));
    });

    const accounts = await client.getAccounts(ID);

    assert.deepEqual(
      accounts.map((account) => account.id),
      ["account-1", "account-2"],
    );
    const accountRequests = fetch.requests.filter((request) => new URL(request.url).pathname === "/accounts");
    assert.equal(accountRequests.length, 2);
    assert.deepEqual(
      accountRequests.map((request) => new URL(request.url).searchParams.get("pageSize")),
      ["500", "500"],
    );
  });

  it("keeps only the last four of a card account's number, as the account owner's card", async () => {
    const card = { ...(accountBody("card-1") as Record<string, unknown>), type: "CREDIT", subtype: "CREDIT_CARD", number: "0009876-5678", creditData: { brand: "VISA" } };
    const { client } = harness((request) => accountsResponse(request, [card]));
    const [account] = await client.getAccounts(ID);
    assert.equal(account?.credit?.ownCardLastFour, "5678");
    assert.doesNotMatch(JSON.stringify(account), /9876/u);
  });

  it("fails the page when an account number is not a string", async () => {
    const card = { ...(accountBody("card-1") as Record<string, unknown>), number: 42 };
    const { client } = harness((request) => accountsResponse(request, [card]));
    await assert.rejects(client.getAccounts(ID), ResponseShapeError);
  });

  it("asks for the item as well as the accounts", async () => {
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }

      if (new URL(request.url).pathname === "/items/" + ID) {
        return json(itemBody(ID));
      }
      return json(accountPage(1, 1, [accountBody("account-1")]));
    });

    await client.getAccounts(ID);

    const item = fetch.requests.find((request) => new URL(request.url).pathname === "/items/" + ID);
    const accounts = fetch.requests.find((request) => new URL(request.url).pathname === "/accounts");
    assert.ok(item);
    assert.equal(new URL(accounts?.url ?? "").searchParams.get("itemId"), ID);
  });

  it("gets every investment page concurrently with its item and returns active positions", async () => {
    const itemResponse = Promise.withResolvers<Response>();
    let itemRequestStarted = false;
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }

      const url = new URL(request.url);
      if (url.pathname === `/items/${ID}`) {
        itemRequestStarted = true;
        return itemResponse.promise;
      }

      assert.equal(url.pathname, "/investments");
      if (!itemRequestStarted) {
        throw new Error("the initial investment page was requested before the item");
      }
      itemResponse.resolve(json(itemBody(ID)));

      const page = Number(url.searchParams.get("page"));
      return json(investmentPage(page, 3, investmentResultsForPage(page)));
    });

    const investments = await client.getInvestments(ID);

    assert.deepEqual(investments, [
      {
        id: "investment-1",
        connectionId: ID,
        institution: "Nubank",
        name: "Investment investment-1",
        type: "FIXED_INCOME",
        subtype: null,
        balanceCents: 12_345,
        currency: "BRL",
        quantity: null,
      },
      {
        id: "investment-3",
        connectionId: ID,
        institution: "Nubank",
        name: "Investment investment-3",
        type: "FIXED_INCOME",
        subtype: null,
        balanceCents: 12_345,
        currency: "BRL",
        quantity: null,
      },
    ]);
    const investmentRequests = fetch.requests.filter((request) => new URL(request.url).pathname === "/investments");
    assert.deepEqual(
      investmentRequests.map((request) => {
        const url = new URL(request.url);
        return {
          itemId: url.searchParams.get("itemId"),
          pageSize: url.searchParams.get("pageSize"),
          page: url.searchParams.get("page"),
        };
      }),
      [
        { itemId: ID, pageSize: "500", page: "1" },
        { itemId: ID, pageSize: "500", page: "2" },
        { itemId: ID, pageSize: "500", page: "3" },
      ],
    );
    assert.equal(fetch.requests.filter((request) => new URL(request.url).pathname === `/items/${ID}`).length, 1);
  });

  it("rejects duplicate investment ids across pages", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      if (new URL(request.url).pathname === `/items/${ID}`) {
        return json(itemBody(ID));
      }

      const page = Number(new URL(request.url).searchParams.get("page"));
      return json(investmentPage(page, 2, [investmentBody("duplicated")]));
    });

    await assert.rejects(client.getInvestments(ID), (error: unknown) => {
      assert.ok(error instanceof ResponseShapeError);
      assert.match(error.message, /id duplicated was already seen/u);
      assert.match(error.message, new RegExp(`investments ${ID}`));
      return true;
    });
  });

  const INVESTMENT_METADATA_CASES: readonly {
    readonly name: string;
    readonly expectedPage: number;
    readonly response: (requestedPage: number) => unknown;
  }[] = [
    {
      name: "first page reports a different page",
      expectedPage: 1,
      response: () => investmentPage(2, 1, []),
    },
    {
      name: "total is fractional",
      expectedPage: 1,
      response: () => ({ ...investmentPage(1, 1, []), total: 0.5 }),
    },
    {
      name: "totalPages is fractional",
      expectedPage: 1,
      response: () => investmentPage(1, 1.5, []),
    },
    {
      name: "total is negative",
      expectedPage: 1,
      response: () => ({ ...investmentPage(1, 1, []), total: -1 }),
    },
    {
      name: "totalPages is less than one",
      expectedPage: 1,
      response: () => investmentPage(1, 0, []),
    },
    {
      name: "a later page changes total",
      expectedPage: 2,
      response: changedInvestmentTotal,
    },
    {
      name: "a later page changes totalPages",
      expectedPage: 2,
      response: changedInvestmentTotalPages,
    },
    {
      name: "a later page reports a different page",
      expectedPage: 2,
      response: (requestedPage) => {
        if (requestedPage === 1) {
          return investmentPage(1, 2, [investmentBody("first")]);
        }
        return investmentPage(3, 2, [investmentBody("second")]);
      },
    },
  ];

  for (const metadataCase of INVESTMENT_METADATA_CASES) {
    it(`rejects investment metadata when ${metadataCase.name}`, async () => {
      const { client, fetch } = harness((request) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }
        if (new URL(request.url).pathname === `/items/${ID}`) {
          return json(itemBody(ID));
        }

        const requestedPage = Number(new URL(request.url).searchParams.get("page"));
        return json(metadataCase.response(requestedPage));
      });

      await assert.rejects(client.getInvestments(ID), (error: unknown) => {
        assert.ok(error instanceof ResponseShapeError);
        assert.match(error.message, new RegExp(`page ${metadataCase.expectedPage}`));
        assert.match(error.message, new RegExp(`investments ${ID}`));
        return true;
      });
      const investmentRequests = fetch.requests.filter((request) => new URL(request.url).pathname === "/investments");
      assert.equal(investmentRequests[metadataCase.expectedPage - 1]?.url.includes(`page=${metadataCase.expectedPage}`), true);
    });
  }

  it("accepts an empty single-page investment response", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      if (new URL(request.url).pathname === `/items/${ID}`) {
        return json(itemBody(ID));
      }
      return json(investmentPage(1, 1, []));
    });

    assert.deepEqual(await client.getInvestments(ID), []);
  });

  const INVESTMENT_FAILURE_CASES: readonly {
    readonly name: string;
    readonly response: Handler;
    readonly message: RegExp;
  }[] = [
    {
      name: "the connection read",
      response: (request) => {
        if (new URL(request.url).pathname === `/items/${ID}`) {
          return json({ message: "unavailable" }, 500);
        }
        return json(investmentPage(1, 1, []));
      },
      message: new RegExp(`connection ${ID}`),
    },
    {
      name: "the first investment page",
      response: (request) => {
        if (new URL(request.url).pathname === `/items/${ID}`) {
          return json(itemBody(ID));
        }
        return json({ message: "unavailable" }, 500);
      },
      message: new RegExp(`investments ${ID}`),
    },
    {
      name: "a later investment page",
      response: (request) => {
        const url = new URL(request.url);
        if (url.pathname === `/items/${ID}`) {
          return json(itemBody(ID));
        }
        if (url.searchParams.get("page") === "1") {
          return json(investmentPage(1, 2, [investmentBody("first")]));
        }
        return json({ message: "unavailable" }, 500);
      },
      message: new RegExp(`investments ${ID}`),
    },
  ];

  for (const failureCase of INVESTMENT_FAILURE_CASES) {
    it(`identifies ${failureCase.name} when an investment request fails`, async () => {
      const { client } = harness((request, index) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }
        return failureCase.response(request, index);
      });

      await assert.rejects(client.getInvestments(ID), (error: Error) => {
        assert.match(error.message, failureCase.message);
        return true;
      });
    });
  }

  function loanBody(id: string): unknown {
    return loanRow(ACTIVE_LOAN, { id });
  }

  function loanHarness(pages: (requestedPage: number) => unknown): Harness {
    return harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      const url = new URL(request.url);
      if (url.pathname === `/items/${ID}`) {
        return json(itemBody(ID));
      }
      return json(pages(Number(url.searchParams.get("page"))));
    });
  }

  it("gets every loan page concurrently with its item, mapped onto the connection", async () => {
    const itemResponse = Promise.withResolvers<Response>();
    let itemRequestStarted = false;
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      const url = new URL(request.url);
      if (url.pathname === `/items/${ID}`) {
        itemRequestStarted = true;
        return itemResponse.promise;
      }
      assert.equal(url.pathname, "/loans");
      if (!itemRequestStarted) {
        throw new Error("the initial loan page was requested before the item");
      }
      itemResponse.resolve(json(itemBody(ID)));
      const page = Number(url.searchParams.get("page"));
      return json(loansPage([loanBody(`loan-${page}`)], page, 3));
    });

    const loans = await client.getLoans(ID);

    assert.deepEqual(loans.map(({ id, connectionId, institution }) => ({ id, connectionId, institution })), [
      { id: "loan-1", connectionId: ID, institution: "Nubank" },
      { id: "loan-2", connectionId: ID, institution: "Nubank" },
      { id: "loan-3", connectionId: ID, institution: "Nubank" },
    ]);
    assert.deepEqual(
      fetch.requests.map((request) => new URL(request.url)).filter((url) => url.pathname === "/loans").map((url) => url.search),
      [1, 2, 3].map((page) => `?itemId=${ID}&pageSize=500&page=${page}`),
    );
    assert.equal(fetch.requests.filter((request) => new URL(request.url).pathname === `/items/${ID}`).length, 1);
  });

  it("rejects duplicate loan ids across pages", async () => {
    const { client } = loanHarness((page) => loansPage([loanBody("duplicated")], page, 2));

    await assert.rejects(client.getLoans(ID), (error: unknown) => {
      assert.ok(error instanceof ResponseShapeError);
      assert.match(error.message, /id duplicated was already seen/u);
      assert.match(error.message, new RegExp(`loans ${ID}`));
      return true;
    });
  });

  const LOAN_METADATA_CASES: readonly {
    readonly name: string;
    readonly expectedPage: number;
    readonly response: (requestedPage: number) => unknown;
  }[] = [
    { name: "the first page reports a different page", expectedPage: 1, response: () => loansPage([], 2, 1) },
    { name: "total is fractional", expectedPage: 1, response: () => ({ ...loansPage([], 1, 1), total: 0.5 }) },
    { name: "total is negative", expectedPage: 1, response: () => ({ ...loansPage([], 1, 1), total: -1 }) },
    { name: "totalPages is fractional", expectedPage: 1, response: () => loansPage([], 1, 1.5) },
    { name: "totalPages is less than one", expectedPage: 1, response: () => loansPage([], 1, 0) },
    {
      name: "a later page changes total",
      expectedPage: 2,
      response: (page) => ({ ...loansPage([loanBody(`loan-${page}`)], page, 2), total: 1 + page }),
    },
    {
      name: "a later page changes totalPages",
      expectedPage: 2,
      response: (page) => ({ ...loansPage([loanBody(`loan-${page}`)], page, page + 1), total: 2 }),
    },
    { name: "a later page reports a different page", expectedPage: 2, response: (page) => loansPage([loanBody(`loan-${page}`)], page * page, 2) },
  ];

  for (const metadataCase of LOAN_METADATA_CASES) {
    it(`rejects loan metadata when ${metadataCase.name}`, async () => {
      const { client } = loanHarness(metadataCase.response);

      await assert.rejects(client.getLoans(ID), (error: unknown) => {
        assert.ok(error instanceof ResponseShapeError);
        assert.match(error.message, new RegExp(`loans ${ID}: page ${metadataCase.expectedPage}`));
        return true;
      });
    });
  }

  it("accepts an empty single-page loan response", async () => {
    const { client } = loanHarness(() => loansPage([], 1, 1));

    assert.deepEqual(await client.getLoans(ID), []);
  });

  const LOAN_FAILURE_CASES: readonly { readonly name: string; readonly failing: string; readonly message: RegExp }[] = [
    { name: "the connection read", failing: `/items/${ID}`, message: new RegExp(`connection ${ID}`) },
    { name: "the loan page", failing: "/loans", message: new RegExp(`loans ${ID}`) },
  ];

  for (const failureCase of LOAN_FAILURE_CASES) {
    it(`identifies ${failureCase.name} when a loan request fails`, async () => {
      const { client } = harness((request) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }
        const url = new URL(request.url);
        if (url.pathname === failureCase.failing) {
          return json({ message: "unavailable" }, 500);
        }
        if (url.pathname === `/items/${ID}`) {
          return json(itemBody(ID));
        }
        return json(loansPage([], 1, 1));
      });

      await assert.rejects(client.getLoans(ID), (error: Error) => {
        assert.match(error.message, failureCase.message);
        return true;
      });
    });
  }

  const HISTORY_POSITION = "position/1";
  const WITHDRAWN_POSITION = "position-2";

  function historyHarness(history: (positionId: string, requestedPage: number) => unknown): Harness {
    return harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      const url = new URL(request.url);
      if (url.pathname === `/items/${ID}`) {
        return json(itemBody(ID));
      }
      if (url.pathname === "/investments") {
        return json(investmentPage(1, 1, [
          investmentBody(HISTORY_POSITION),
          investmentBody(WITHDRAWN_POSITION, { status: "TOTAL_WITHDRAWAL", balance: 0, amount: 0 }),
        ]));
      }
      const match = /^\/investments\/([^/]+)\/transactions$/u.exec(url.pathname);
      assert.ok(match !== null, `unexpected request ${url.pathname}`);
      return json(history(decodeURIComponent(match[1] ?? ""), Number(url.searchParams.get("page"))));
    });
  }

  function movementBody(id: string): unknown {
    return movementRow(HELD_CDB_BUY, { id });
  }

  it("walks every position's history to totalPages, each path with its own query", async () => {
    const { client, fetch } = historyHarness((positionId, page) => {
      if (positionId === WITHDRAWN_POSITION) {
        return historyPage([]);
      }
      return historyPage([movementBody(`movement-${page}`)], page, 3);
    });

    const histories = await client.getInvestmentHistory(ID);

    assert.deepEqual(
      histories.map(({ id, connectionId, institution, withdrawn, movements }) => ({
        id,
        connectionId,
        institution,
        withdrawn,
        movements: movements.map((movement) => movement.id),
      })),
      [
        { id: HISTORY_POSITION, connectionId: ID, institution: "Nubank", withdrawn: false, movements: ["movement-1", "movement-2", "movement-3"] },
        { id: WITHDRAWN_POSITION, connectionId: ID, institution: "Nubank", withdrawn: true, movements: [] },
      ],
    );
    const paths = fetch.requests.map((request) => new URL(request.url)).map((url) => `${url.pathname}${url.search}`);
    assert.deepEqual(paths.filter((path) => path.includes("/transactions")).sort(), [
      "/investments/position%2F1/transactions?pageSize=500&page=1",
      "/investments/position%2F1/transactions?pageSize=500&page=2",
      "/investments/position%2F1/transactions?pageSize=500&page=3",
      `/investments/${WITHDRAWN_POSITION}/transactions?pageSize=500&page=1`,
    ]);
    assert.deepEqual(paths.filter((path) => path.startsWith("/investments?")), [`/investments?itemId=${ID}&pageSize=500&page=1`]);
    assert.equal(paths.filter((path) => path === `/items/${ID}`).length, 1);
  });

  it("keeps the fully withdrawn position that getInvestments drops", async () => {
    const { client } = historyHarness(() => historyPage([]));

    const [history, investments] = await Promise.all([client.getInvestmentHistory(ID), client.getInvestments(ID)]);

    assert.deepEqual(history.map(({ id }) => id), [HISTORY_POSITION, WITHDRAWN_POSITION]);
    assert.deepEqual(investments.map(({ id }) => id), [HISTORY_POSITION]);
  });

  it("rejects a movement id repeated across a position's pages, naming the position", async () => {
    const { client } = historyHarness((positionId, page) => {
      if (positionId === WITHDRAWN_POSITION) {
        return historyPage([]);
      }
      return historyPage([movementBody("duplicated")], page, 2);
    });

    await assert.rejects(client.getInvestmentHistory(ID), (error: unknown) => {
      assert.ok(error instanceof ResponseShapeError);
      assert.match(error.message, new RegExp(`investment transactions ${HISTORY_POSITION}: id duplicated was already seen`, "u"));
      return true;
    });
  });

  it("maps every movement of the position onto the domain", async () => {
    const { client } = historyHarness((positionId) => {
      if (positionId === WITHDRAWN_POSITION) {
        return historyPage([]);
      }
      return historyPage([HELD_CDB_SELL]);
    });

    const [held] = await client.getInvestmentHistory(ID);

    assert.deepEqual(held?.movements, [
      {
        id: HELD_CDB_SELL.id,
        date: "2026-09-15",
        type: "sell",
        grossCents: 100_000,
        netCents: 94_850,
        incomeTaxCents: 5150,
        iofCents: null,
        description: null,
      },
    ]);
  });

  const HISTORY_FAILURE_CASES: readonly { readonly name: string; readonly failing: string; readonly message: RegExp }[] = [
    { name: "the connection read", failing: `/items/${ID}`, message: new RegExp(`connection ${ID}`, "u") },
    { name: "the position list", failing: "/investments", message: new RegExp(`investments ${ID}`, "u") },
    {
      name: "one position's history",
      failing: `/investments/${WITHDRAWN_POSITION}/transactions`,
      message: new RegExp(`investment transactions ${WITHDRAWN_POSITION}`, "u"),
    },
  ];

  for (const failureCase of HISTORY_FAILURE_CASES) {
    it(`identifies ${failureCase.name} when an investment history request fails`, async () => {
      const { client } = harness((request) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }
        const url = new URL(request.url);
        if (url.pathname === failureCase.failing) {
          return json({ message: "unavailable" }, 500);
        }
        if (url.pathname === `/items/${ID}`) {
          return json(itemBody(ID));
        }
        if (url.pathname === "/investments") {
          return json(investmentPage(1, 1, [investmentBody(WITHDRAWN_POSITION)]));
        }
        return json(historyPage([]));
      });

      await assert.rejects(client.getInvestmentHistory(ID), (error: Error) => {
        assert.match(error.message, failureCase.message);
        return true;
      });
    });
  }

  it("puts the requested account id in the path", async () => {
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }

      if (new URL(request.url).pathname === "/accounts/acc-1") {
        return json(accountBody("acc-1"));
      }
      return json(itemBody(ID));
    });

    await client.getAccount("acc-1");

    const read = fetch.requests.find((request) => request.url.includes("/accounts/"));
    const owner = fetch.requests.find((request) => request.url.includes("/items/"));
    assert.match(read?.url ?? "", /\/accounts\/acc-1(\?|$)/);
    assert.match(owner?.url ?? "", new RegExp(`/items/${ID}$`));
  });

  it("reuses the cached key across requests", async () => {
    const { client, authCount } = harness();

    await client.getConnection(ID);
    await client.getConnection(OTHER_ID);

    assert.equal(authCount(), 1);
  });

  it("renews the key at the margin, not at its expiry", async () => {
    const { client, clock, authCount } = harness();

    await client.getConnection(ID);
    assert.equal(authCount(), 1);

    clock.advance(KEY_LIFETIME_MS - 10 * 60 * 1000 - 60_000);
    await client.getConnection(ID);
    assert.equal(authCount(), 1, "renewed before the margin was reached");

    clock.advance(60_000);
    await client.getConnection(ID);
    assert.equal(authCount(), 2, "still using a key at the renewal margin");
  });

  /**
   * Found by mutation testing: `now + KEY_FALLBACK_LIFETIME_MS` could be flipped
   * to `now -` with the whole suite still green. A key Pluggy hands us that is
   * not a JWT would then be born expired, and the client would re-authenticate
   * on every single request instead of once.
   */
  it("falls back to a future expiry for a key with no exp claim, not a past one", async () => {
    const { client, authCount } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: "opaque-key-that-is-not-a-jwt" });
      }
      return json(itemBody(ID));
    });

    await client.getConnection(ID);
    await client.getConnection(OTHER_ID);

    assert.equal(authCount(), 1, "re-authenticated for every request, so the fallback expiry is in the past");
  });

  it("uses a JWT expiry that is shorter than the fallback lifetime", async () => {
    const expiresAt = new Date(NOW.getTime() + 45 * 60 * 1000);
    const { client, clock, authCount } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(expiresAt) });
      }
      return json(itemBody(ID));
    });

    await client.getConnection(ID);
    clock.advance(35 * 60 * 1000);
    await client.getConnection(ID);

    assert.equal(authCount(), 2, "ignored the JWT expiry and used the fallback lifetime");
  });

  it("issues one POST /auth for concurrent cold requests", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const clock = fixedClock(NOW);
    const fetch = fakeFetch(async (request) => {
      if (isAuth(request)) {
        await gate;
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(itemBody(request.url.split("/").pop() ?? ID));
    });

    const client = createPluggyClient({ credentials: CREDENTIALS, clock, fetch, baseUrl: BASE_URL, log: fakeLogger() });

    const pending = Promise.all([
      client.getConnection(ID),
      client.getConnection(OTHER_ID),
      client.getConnection(ID),
    ]);
    release();
    await pending;

    assert.equal(fetch.requests.filter(isAuth).length, 1);
  });

  it("forces one refresh and one retry on a 401, then gives up", async () => {
    const { client, fetch, authCount } = harness((request, index) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      if (index === 1) {
        return json({ message: "expired" }, 401);
      }
      return json(itemBody(ID));
    });

    await client.getConnection(ID);

    assert.equal(authCount(), 2, "the 401 did not force a refresh");
    assert.equal(fetch.requests.filter((request) => !isAuth(request)).length, 2);
  });

  it("fails with AuthError when the retried request is refused again", async () => {
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ message: "nope" }, 401);
    });

    await assert.rejects(client.getConnection(ID), AuthError);
    assert.equal(fetch.requests.filter((request) => !isAuth(request)).length, 2, "retried more than once");
  });

  it("reports refused credentials as an AuthError without retrying forever", async () => {
    const { client, authCount } = harness((request) => {
      if (isAuth(request)) {
        return json({ message: "bad credentials" }, 401);
      }
      return json(itemBody(ID));
    });

    await assert.rejects(
      client.verifyCredentials(),
      (error: unknown) => error instanceof AuthError && /authenticating.*PLUGGY_CLIENT_ID/.test(error.message),
    );
    assert.equal(authCount(), 1);
  });

  it("names a malformed auth response", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: null });
      }
      return json(itemBody(ID));
    });

    await assert.rejects(
      client.verifyCredentials(),
      (error: unknown) => error instanceof ResponseShapeError && /the \/auth response did not match/.test(error.message),
    );
  });

  it("maps the status codes onto distinguishable errors", async () => {
    const cases = [
      { status: 401, expected: AuthError, kind: "auth", message: /PLUGGY_CLIENT_ID/ },
      { status: 403, expected: AuthError, kind: "auth", message: /PLUGGY_CLIENT_ID/ },
      { status: 404, expected: NotFoundError, kind: "unknown-connection", message: /wrong id/ },
      { status: 429, expected: RateLimitError, kind: "rate-limited", message: new RegExp(`connection ${ID}`) },
      {
        status: 500,
        expected: HttpError,
        kind: "unavailable",
        message: new RegExp(`Pluggy returned 500 while connection ${ID} — no`),
      },
    ];

    for (const { status, expected, kind, message } of cases) {
      const { client } = harness((request) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }
        return json({ message: "no" }, status);
      });

      await assert.rejects(
        client.getConnection(ID),
        (error: unknown) => {
          if (!(error instanceof expected) || error.kind !== kind) return false;
          assert.match(error.message, message);
          return true;
        },
        `status ${status}`,
      );
    }
  });

  it("identifies the failed endpoint in account lookups", async () => {
    const cases: readonly {
      readonly why: string;
      readonly request: (client: ReturnType<typeof createPluggyClient>) => Promise<unknown>;
      readonly response: Handler;
      readonly message: RegExp;
    }[] = [
      {
        why: "the connection read before an account list",
        request: (client) => client.getAccounts(ID),
        response: (request) => {
          if (request.url.endsWith(`/items/${ID}`)) {
            return json({ message: "unavailable" }, 500);
          }
          return json(accountPage(1, 1, []));
        },
        message: new RegExp(`connection ${ID}`),
      },
      {
        why: "the first account-list page",
        request: (client) => client.getAccounts(ID),
        response: (request) => {
          if (request.url.endsWith(`/items/${ID}`)) {
            return json(itemBody(ID));
          }
          return json({ message: "unavailable" }, 500);
        },
        message: new RegExp(`accounts ${ID}`),
      },
      {
        why: "a later account-list page",
        request: (client) => client.getAccounts(ID),
        response: (request) => {
          if (request.url.endsWith(`/items/${ID}`)) return json(itemBody(ID));
          if (request.url.includes("page=1")) return json(accountPage(1, 2, [accountBody("first")]));
          return json({ message: "unavailable" }, 500);
        },
        message: new RegExp(`accounts ${ID}`),
      },
      {
        why: "an account read",
        request: (client) => client.getAccount("account-1"),
        response: () => json({ message: "unavailable" }, 500),
        message: /account account-1/,
      },
      {
        why: "the account owner's connection read",
        request: (client) => client.getAccount("account-1"),
        response: (request) => {
          if (request.url.endsWith("/accounts/account-1")) {
            return json(accountBody("account-1"));
          }
          return json({ message: "unavailable" }, 500);
        },
        message: new RegExp(`connection ${ID}`),
      },
    ];

    for (const { why, request, response, message } of cases) {
      const { client } = harness((fetchRequest, index) => {
        if (isAuth(fetchRequest)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }
        return response(fetchRequest, index);
      });

      await assert.rejects(request(client), (error: Error) => {
        assert.match(error.message, message, why);
        return true;
      });
    }
  });

  it("preserves a Pluggy failure's kind and message", () => {
    const error = new PluggyError("Pluggy is unavailable", "unavailable", 503);

    assert.deepEqual(toFailure(error), { kind: "unavailable", message: "Pluggy is unavailable" });
  });

  it("turns an unknown failure into an unavailable failure", () => {
    const error = new Error("network interrupted");

    assert.deepEqual(toFailure(error), { kind: "unavailable", message: String(error) });
  });

  it("waits out a 429 on a read too, since both paths share the send function", async () => {
    const { client, slept, fetch, log } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ message: "slow down" }, 429, { "retry-after": "3" });
    });

    await assert.rejects(client.getConnection(ID), RateLimitError);

    assert.deepEqual(slept, Array.from({ length: RATE_LIMIT_RETRIES }, () => 3_000));
    assert.equal(fetch.requests.filter((request) => !isAuth(request)).length, RATE_LIMIT_RETRIES + 1);
    assert.ok(fetch.requests.filter((request) => !isAuth(request)).every((request) => request.apiKey !== null));
    assert.deepEqual(
      log.lines.filter((line) => line.level === "warn"),
      Array.from({ length: RATE_LIMIT_RETRIES }, (_, index) => ({
        level: "warn",
        fields: {
          method: "GET",
          path: `/items/${ID}`,
          attempt: index + 1,
          maxRetries: RATE_LIMIT_RETRIES,
        },
        message: "rate limit response; retrying",
      })),
    );
    assert.doesNotMatch(JSON.stringify(log.lines), /client-secret/);
  });

  it("rejects a 200 whose body is not the shape we expect", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ id: ID, connector: "Nubank" });
    });

    await assert.rejects(
      client.getConnection(ID),
      (error: unknown) =>
        error instanceof ResponseShapeError &&
        error.kind === "bad-response" &&
        /connection .* did not match the shape we expect, at: connector/.test(error.message),
    );
  });

  it("rejects a successful response that is not JSON", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return new Response("<html>gateway</html>", { status: 200 });
    });

    await assert.rejects(
      client.getConnection(ID),
      (error: unknown) => error instanceof ResponseShapeError && /body that is not JSON/.test(error.message),
    );
  });

  it("names every malformed field in a successful item response", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(itemBody(ID, { connector: {}, parameter: {} }));
    });

    await assert.rejects(client.getConnection(ID), (error: Error) => {
      assert.equal(
        error.message,
        `connection ${ID} did not match the shape we expect, at: connector.name, parameter.name, parameter.label`,
      );
      return true;
    });
  });

  it("names a root-level item response mismatch", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(null);
    });

    await assert.rejects(client.getConnection(ID), (error: Error) => {
      assert.equal(error.message, `connection ${ID} did not match the shape we expect, at: (root)`);
      return true;
    });
  });

  it("passes every request through the limiter, auth included", async () => {
    const clock = fixedClock(NOW);
    const acquired: number[] = [];
    const fetch = fakeFetch((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(itemBody(ID));
    });

    const client = createPluggyClient({
      credentials: CREDENTIALS,
      clock,
      fetch,
      baseUrl: BASE_URL,
      limiter: {
        acquire: async () => {
          acquired.push(acquired.length);
        },
      },
      log: fakeLogger(),
    });

    await client.getConnection(ID);

    assert.equal(acquired.length, fetch.requests.length);
    assert.equal(acquired.length, 2);
  });

  it("reads the MFA prompt's label out of the item", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(
        itemBody(ID, {
          status: "WAITING_USER_INPUT",
          executionStatus: "WAITING_USER_INPUT",
          parameter: { name: "token", label: "Chave de segurança", type: "string" },
        }),
      );
    });

    assert.equal((await client.getConnection(ID)).parameter, "Chave de segurança");
  });

  it("flattens the statusDetail warnings a PARTIAL_SUCCESS carries", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(
        itemBody(ID, {
          status: "UPDATED",
          executionStatus: "PARTIAL_SUCCESS",
          statusDetail: {
            creditCards: {
              isUpdated: false,
              warnings: [{ code: "423", message: "Open Finance monthly rate limit reached" }],
            },
            accounts: { isUpdated: true, warnings: [] },
          },
        }),
      );
    });

    assert.deepEqual((await client.getConnection(ID)).warnings, [
      "creditCards: Open Finance monthly rate limit reached",
    ]);
  });

  it("ignores an advisory product without status details", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(itemBody(ID, { statusDetail: { accounts: null } }));
    });

    assert.deepEqual((await client.getConnection(ID)).warnings, []);
  });

  it("survives a statusDetail shaped in a way we did not predict", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(itemBody(ID, { statusDetail: "something else entirely" }));
    });

    const connection = await client.getConnection(ID);

    assert.equal(connection.id, ID, "an advisory field cost us a whole connection");
    assert.deepEqual(connection.warnings, []);
  });

  it("repeats Pluggy's own explanation of a 400 rather than only its number", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(
        {
          code: 400,
          codeDescription: "CONNECTOR_REQUIRED_PARAMETER_VALIDATION_ERROR",
          message: "The parameter 'token' is required to be renewed for item update.",
        },
        400,
      );
    });

    await assert.rejects(client.getConnection(ID), (error: Error) => {
      assert.equal(
        error.message,
        `Pluggy returned 400 while connection ${ID} — CONNECTOR_REQUIRED_PARAMETER_VALIDATION_ERROR: The parameter 'token' is required to be renewed for item update.`,
      );
      return true;
    });
  });

  it("carries the retry-after date out of a login-failure lockout", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(
        {
          code: 400,
          codeDescription: "TOO_MANY_CONSECUTIVE_LOGIN_FAILURES",
          message: "Too many consecutive login failures.",
          data: { canRetryAfterDate: "2026-07-26T12:15:00.000Z" },
        },
        400,
      );
    });

    await assert.rejects(client.getConnection(ID), (error: Error) => {
      assert.match(error.message, /retry after 2026-07-26T12:15:00.000Z/);
      return true;
    });
  });

  it("still says something useful when the error body is not an envelope", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return new Response("<html>gateway</html>", { status: 502 });
    });

    await assert.rejects(client.getConnection(ID), (error: Error) => {
      assert.equal(error.message, `Pluggy returned 502 while connection ${ID}`);
      return true;
    });
  });

  it("keeps the custom not-found message instead of Pluggy's envelope", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ message: "wrong account" }, 404);
    });

    await assert.rejects(client.getConnection(ID), (error: Error) => {
      assert.equal(error.message, "not found — wrong id, or an id belonging to another Pluggy account");
      return true;
    });
  });

  it("omits null fields from Pluggy's unavailable-error detail", async () => {
    const cases = [
      {
        body: { codeDescription: null, message: "temporarily unavailable", data: null },
        expected: `Pluggy returned 503 while connection ${ID} — temporarily unavailable`,
      },
      {
        body: { codeDescription: null, message: null, data: { canRetryAfterDate: null } },
        expected: `Pluggy returned 503 while connection ${ID}`,
      },
    ];

    for (const { body, expected } of cases) {
      const { client } = harness((request) => {
        if (isAuth(request)) {
          return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
        }
        return json(body, 503);
      });

      await assert.rejects(client.getConnection(ID), (error: Error) => {
        assert.equal(error.message, expected);
        return true;
      });
    }
  });

  it("falls back to a minute when the 429 names no delay", async () => {
    const { client, slept } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ message: "slow down" }, 429);
    });

    await assert.rejects(client.getConnection(ID), RateLimitError);

    assert.deepEqual(slept, Array.from({ length: RATE_LIMIT_RETRIES }, () => 60_000));
  });

  it("falls back to a minute when the 429 names a zero delay", async () => {
    const { client, slept } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ message: "slow down" }, 429, { "retry-after": "0" });
    });

    await assert.rejects(client.getConnection(ID), RateLimitError);

    assert.deepEqual(slept, Array.from({ length: RATE_LIMIT_RETRIES }, () => 60_000));
  });

  it("recovers when the retry after a 429 succeeds", async () => {
    let attempts = 0;
    const { client, slept } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      attempts += 1;
      if (attempts === 1) {
        return json({ message: "slow down" }, 429, { "retry-after": "1" });
      }
      return json(itemBody(ID));
    });

    assert.equal((await client.getConnection(ID)).id, ID);
    assert.deepEqual(slept, [1_000]);
  });

  it("requests the consent by itemId", async () => {
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(consentPage([consentBody()]));
    });

    await client.getConsent(ID);

    const consentRequest = fetch.requests.find((request) => new URL(request.url).pathname === "/consents");
    assert.ok(consentRequest);
    assert.equal(new URL(consentRequest.url).searchParams.get("itemId"), ID);
  });

  it("returns null when the consent list is empty", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(consentPage([]));
    });

    assert.equal(await client.getConsent(ID), null);
  });

  it("maps the first consent, dropping the itemId that belongs to a different item", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(
        consentPage([
          consentBody({ expiresAt: "2026-08-01T00:00:00.000Z", revokedAt: null, products: ["ACCOUNTS"] }),
        ]),
      );
    });

    assert.deepEqual(await client.getConsent(ID), {
      expiresAt: new Date("2026-08-01T00:00:00.000Z"),
      revokedAt: null,
      products: ["ACCOUNTS"],
    });
  });

  it("carries a revoked consent's date rather than dropping it", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(consentPage([consentBody({ revokedAt: "2026-07-20T00:00:00.000Z" })]));
    });

    const consent = await client.getConsent(ID);

    assert.deepEqual(consent?.revokedAt, new Date("2026-07-20T00:00:00.000Z"));
  });

  it("reads consecutiveFailedLoginAttempts into Connection.failedLogins", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(itemBody(ID, { consecutiveFailedLoginAttempts: 3 }));
    });

    assert.equal((await client.getConnection(ID)).failedLogins, 3);
  });

  it("reports failedLogins as null when the field is absent from the body", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      const body = itemBody(ID) as Record<string, unknown>;
      delete body["consecutiveFailedLoginAttempts"];
      return json(body);
    });

    assert.equal((await client.getConnection(ID)).failedLogins, null);
  });
});

describe("the transaction walk picks the counterparty by sign", () => {
  const BANK_ACCOUNT: Account = { ...TRANSACTION_ACCOUNT, id: "acc-bank", name: "Checking", type: "BANK", subtype: "CHECKING_ACCOUNT" };
  const OWNER = { name: "Dono Da Conta", documentNumber: { value: "123.456.789-09", type: "CPF" } };
  const FULANO = { name: "Fulano", documentNumber: { value: "987.654.321-00", type: "CPF" } };

  function pixRow(id: string, amount: number, paymentData: Record<string, unknown>): unknown {
    return { ...(transactionBody(id, BANK_ACCOUNT.id) as Record<string, unknown>), amount, paymentData: { paymentMethod: "PIX", ...paymentData } };
  }

  async function walk(rows: readonly unknown[]) {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ results: rows, next: null });
    });
    return client.getTransactions(BANK_ACCOUNT);
  }

  it("reads the payer on a credit, not the receiver who is the account owner", async () => {
    const [credit] = await walk([pixRow("credit", 50, { payer: FULANO, receiver: OWNER })]);

    assert.equal(credit?.amountCents, 5_000);
    assert.equal(credit?.document, "98765432100");
    assert.equal(credit?.counterpartyName, "Fulano");
  });

  it("reads the receiver on a debit", async () => {
    const [debit] = await walk([pixRow("debit", -50, { payer: OWNER, receiver: FULANO })]);

    assert.equal(debit?.document, "98765432100");
    assert.equal(debit?.counterpartyName, "Fulano");
  });

  it("leaves a credit whose payer key is absent without a counterparty", async () => {
    const [credit] = await walk([pixRow("credit", 50, { receiver: OWNER })]);

    assert.equal(credit?.document, null);
    assert.equal(credit?.counterpartyName, null);
  });

  it("keeps the receiver on a zero-amount row, which is no credit", async () => {
    const [row] = await walk([pixRow("zero", 0, { payer: OWNER, receiver: FULANO })]);

    assert.equal(row?.document, "98765432100");
  });

  it("keeps the counterparty's name when its document is missing", async () => {
    const [debit] = await walk([pixRow("debit", -50, { receiver: { name: "Fulano", documentNumber: null } })]);

    assert.equal(debit?.document, null);
    assert.equal(debit?.counterpartyName, "Fulano");
  });

  it("leaves a credit with no payer without a counterparty, even when the receiver is known", async () => {
    const [credit] = await walk([pixRow("credit", 50, { payer: null, receiver: OWNER })]);

    assert.equal(credit?.document, null);
    assert.equal(credit?.counterpartyName, null);
    assert.equal(credit?.paymentMethod, "PIX");
  });
});

describe("getIdentity", () => {
  it("asks for one connection's identity and returns only the owner's document and tax number, as digits", async () => {
    const { client, fetch } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json(identityBody());
    });

    const identity = await client.getIdentity(ID);

    assert.deepEqual(identity, { document: "12345678909", documentType: "CPF", taxNumber: "12345678909" });
    const url = new URL(fetch.requests.filter((request) => !isAuth(request))[0]?.url ?? "");
    assert.equal(url.pathname, "/identity");
    assert.equal(url.searchParams.get("itemId"), ID);
  });

  it("rejects when Pluggy has no identity for the connection", async () => {
    const { client } = harness((request) => {
      if (isAuth(request)) {
        return json({ apiKey: fakeJwt(new Date(NOW.getTime() + KEY_LIFETIME_MS)) });
      }
      return json({ message: "not found" }, 404);
    });

    await assert.rejects(() => client.getIdentity(ID), NotFoundError);
  });
});
