import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { account, connection, threeConnections } from "../../fakes/fake-bank.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import { fakeSource } from "../../fakes/fake-source.ts";
import type { Source } from "../../../src/mcp/source.ts";
import {
  handleGetAccounts,
  handleGetBalanceByAccount,
  registerGetAccounts,
  registerGetBalanceByAccount,
} from "../../../src/mcp/tools/accounts.ts";
import { registerGetBalance } from "../../../src/mcp/tools/balance.ts";

function payload(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): unknown {
  return JSON.parse(message(result));
}

function message(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  const first = result.content[0];
  assert.ok(first !== undefined);
  assert.equal(first.type, "text");
  assert.ok(first.text !== undefined);

  return first.text;
}

function deps(source: Source, log: ReturnType<typeof fakeLogger>) {
  let reader = null;
  let writer = null;
  if (source.ok) {
    reader = source.reader;
    writer = source.writer;
  }
  return { source, log, reader, writer, clock: { now: () => new Date() } };
}


describe("MCP account tools", () => {
  const log = fakeLogger();

  it("never describes a credit figure as a bill or debt", () => {
    const descriptions: string[] = [];
    const server = {
      registerTool(_name: string, options: { readonly description: string }): void {
        descriptions.push(options.description);
      },
    };

    registerGetAccounts(server as never, deps(fakeSource(), log));
    registerGetBalanceByAccount(server as never, deps(fakeSource(), log));
    registerGetBalance(server as never, deps(fakeSource(), log));

    for (const description of descriptions) {
      assert.doesNotMatch(description, /\bbill\b/i);
      assert.doesNotMatch(description, /\bdebt\b/i);
    }
  });

  it("passes the requested account id through to the bank", async () => {
    const source = fakeSource();

    await handleGetBalanceByAccount(deps(source, log), { accountId: "acc-5" });

    assert.ok(source.bank.calls.includes("getAccount:acc-5"));
  });

  const refusals = [
    {
      why: "an account belonging to an unconfigured connection",
      source: () => {
        const fixture = threeConnections();
        return fakeSource({
          accounts: {
            ...fixture.accounts,
            "conn-unconfigured": [account("acc-unconfigured", { connectionId: "conn-unconfigured" })],
          },
        });
      },
      accountId: "acc-unconfigured",
    },
    {
      why: "an account Pluggy does not recognise",
      source: () => fakeSource(),
      accountId: "missing-account",
    },
  ];

  for (const refusal of refusals) {
    it(`refuses ${refusal.why}`, async () => {
      const result = await handleGetBalanceByAccount(deps(refusal.source(), log), { accountId: refusal.accountId });

      assert.equal(result.isError, true);
      assert.match(message(result), /unknown account/i);
      assert.doesNotMatch(message(result), /balance/i);
    });
  }

  it("keeps the holder card's last four out of getAccounts", async () => {
    const card = account("card-h", {
      type: "CREDIT",
      subtype: "CREDIT_CARD",
      credit: { limitCents: 100_000, availableLimitCents: 80_000, balanceCloseDate: null, balanceDueDate: null, brand: "Visa", holderLastFour: "9999" },
    });
    const source = fakeSource({ connections: [connection("conn-1")], accounts: { "conn-1": [card] } });

    const result = await handleGetAccounts(deps(source, log));

    assert.deepEqual(payload(result), {
      accounts: [{
        id: "card-h", connectionId: "conn-1", institution: "Nubank", name: "Account card-h", type: "CREDIT", subtype: "CREDIT_CARD",
        usedCredit: "123.45", currency: "BRL", lastUpdatedAt: "2026-07-25T09:00:00.000Z",
        credit: { limit: "1000.00", availableLimit: "800.00", brand: "Visa" },
      }],
      unavailable: [],
    });
  });

  it("lists every account with the unavailable connections named", async () => {
    const source = fakeSource({ unreachable: { "conn-2": new Error("Nubank is unavailable") } });

    const result = await handleGetAccounts(deps(source, log));

    assert.equal(result.isError, undefined);
    assert.deepEqual(payload(result), {
      accounts: [
        {
          id: "acc-1",
          connectionId: "conn-1",
          institution: "Nubank",
          name: "Account acc-1",
          type: "BANK",
          subtype: "CHECKING_ACCOUNT",
          balance: "123.45",
          currency: "BRL",
          lastUpdatedAt: "2026-07-25T09:00:00.000Z",
        },
        {
          id: "acc-2",
          connectionId: "conn-1",
          institution: "Nubank",
          name: "Account acc-2",
          type: "CREDIT",
          subtype: "CREDIT_CARD",
          usedCredit: "123.45",
          currency: "BRL",
          lastUpdatedAt: "2026-07-25T09:00:00.000Z",
          credit: {
            limit: "1000.00",
            availableLimit: "800.00",
            brand: "Mastercard",
          },
        },
        {
          id: "acc-5",
          connectionId: "conn-3",
          institution: "Nubank",
          name: "Account acc-5",
          type: "BANK",
          subtype: "CHECKING_ACCOUNT",
          balance: "123.45",
          currency: "BRL",
          lastUpdatedAt: "2026-07-25T09:00:00.000Z",
        },
        {
          id: "acc-6",
          connectionId: "conn-3",
          institution: "Nubank",
          name: "Account acc-6",
          type: "CREDIT",
          subtype: "CREDIT_CARD",
          usedCredit: "123.45",
          currency: "BRL",
          lastUpdatedAt: "2026-07-25T09:00:00.000Z",
          credit: {
            limit: "1000.00",
            availableLimit: "800.00",
            brand: "Mastercard",
          },
        },
      ],
      unavailable: [
        {
          connectionId: "conn-2",
          kind: "unavailable",
          message: "Error: Nubank is unavailable",
        },
      ],
    });
  });

  describe("holder", () => {
    const CPF = "12345678909";
    const CNPJ = "12345678000190";
    const identities = {
      "conn-1": { document: CPF, documentType: "CPF", taxNumber: CNPJ },
      "conn-3": { document: CPF, documentType: "CPF", taxNumber: null },
    };

    it("marks every account, cards included, with its connection's holder, and none when there is no identity", async () => {
      const source = fakeSource({ identities });

      const result = await handleGetAccounts(deps(source, log));
      const accounts = (payload(result) as { accounts: { id: string; holder?: string }[] }).accounts;

      assert.deepEqual(
        accounts.map(({ id, holder }) => [id, holder]),
        [
          ["acc-1", "company"], ["acc-2", "company"],
          ["acc-3", undefined], ["acc-4", undefined],
          ["acc-5", "person"], ["acc-6", "person"],
        ],
      );
      assert.equal(source.bank.calls.filter((call) => call.startsWith("identity:")).length, 3);
    });

    it("leaves the holder out when the connection's identity is unavailable", async () => {
      const result = await handleGetAccounts(deps(fakeSource({ identities, unreachableIdentity: ["conn-1"] }), log));
      const accounts = (payload(result) as { accounts: { id: string; holder?: string }[] }).accounts;

      assert.equal(result.isError, undefined);
      assert.equal(accounts.find(({ id }) => id === "acc-1")?.holder, undefined);
      assert.equal(accounts.find(({ id }) => id === "acc-5")?.holder, "person");
    });

    it("gives one account its connection's holder", async () => {
      const source = fakeSource({ identities });

      const result = await handleGetBalanceByAccount(deps(source, log), { accountId: "acc-2" });

      assert.equal((payload(result) as { holder?: string }).holder, "company");
      assert.ok(source.bank.calls.includes("identity:conn-1"));
    });
  });

  it("publishes a credit card's figure as usedCredit, never as balance", async () => {
    const result = await handleGetAccounts(deps(fakeSource(), log));
    const accounts = payload(result) as { accounts: { type: string; usedCredit?: string; balance?: string }[] };
    const credit = accounts.accounts.find((candidate) => candidate.type === "CREDIT");

    assert.ok(credit !== undefined);
    assert.equal(credit.usedCredit, "123.45");
    assert.equal("balance" in credit, false);
  });

  it("still publishes a bank account's figure as balance", async () => {
    const result = await handleGetAccounts(deps(fakeSource(), log));
    const accounts = payload(result) as { accounts: { type: string; usedCredit?: string; balance?: string }[] };
    const bank = accounts.accounts.find((candidate) => candidate.type === "BANK");

    assert.ok(bank !== undefined);
    assert.equal(bank.balance, "123.45");
    assert.equal("usedCredit" in bank, false);
  });

  it("errors when every configured connection is unavailable and no accounts came back", async () => {
    const source = fakeSource({
      accounts: { "conn-1": [], "conn-2": [], "conn-3": [] },
      unreachable: { "conn-2": new Error("Nubank is unavailable") },
    });

    const result = await handleGetAccounts(deps(source, log));

    assert.equal(result.isError, true);
    assert.match(message(result), /conn-1/);
    assert.match(message(result), /conn-2/);
    assert.match(message(result), /conn-3/);
  });

  it("stays an ordinary result when one connection is alive and another is unavailable", async () => {
    const source = fakeSource({ unreachable: { "conn-2": new Error("Nubank is unavailable") } });

    const result = await handleGetAccounts(deps(source, log));

    assert.equal(result.isError, undefined);
    const parsed = payload(result) as { accounts: unknown[]; unavailable: unknown[] };
    assert.ok(parsed.accounts.length > 0);
    assert.equal(parsed.unavailable.length, 1);
  });

  it("stays an ordinary result when zero connections are configured and none are unavailable", async () => {
    const source = fakeSource({ connections: [], accounts: {} });

    const result = await handleGetAccounts(deps(source, log));

    assert.equal(result.isError, undefined);
    assert.deepEqual(payload(result), { accounts: [], unavailable: [] });
  });

  it("reports the config problems when the source is broken", async () => {
    const result = await handleGetAccounts(
      deps({ ok: false, problems: ["PLUGGY_CLIENT_SECRET is missing or empty."] }, log),
    );

    assert.equal(result.isError, true);
    assert.match(message(result), /PLUGGY_CLIENT_SECRET/);
  });
});
