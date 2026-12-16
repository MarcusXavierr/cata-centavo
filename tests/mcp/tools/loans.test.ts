import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { handleGetLoans } from "../../../src/mcp/tools/loans.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import {
  ACTIVE_LOAN,
  loanRequests,
  loanRow,
  OVERDRAFT,
  pluggyLoanSource,
  SETTLED_LOAN,
  type LoanNetwork,
} from "../../fakes/pluggy-loans.ts";
import type { FakeFetch } from "../../fakes/fake-fetch.ts";

type Contract = Readonly<Record<string, unknown>> & { readonly id: string };
type Payload = {
  readonly contracts: readonly Contract[];
  readonly totals: readonly { readonly currency: string; readonly outstanding: string }[];
  readonly totalContracts: number;
  readonly unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[];
};
type Call = { readonly isError: boolean | undefined; readonly text: string; readonly fetch: FakeFetch };

async function callGetLoans(network: LoanNetwork, input: unknown): Promise<Call> {
  const { source, fetch } = pluggyLoanSource(network);
  const deps: ToolDeps = {
    source,
    log: fakeLogger(),
    reader: source.reader,
    writer: source.writer,
    clock: { now: () => new Date("2026-12-13T12:00:00.000Z") },
  };
  const result = await handleGetLoans(deps, input);
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  return { isError: result.isError, text: first.text, fetch };
}

async function loansFrom(network: LoanNetwork, input: unknown = {}): Promise<Payload> {
  const { isError, text } = await callGetLoans(network, input);
  assert.equal(isError, undefined, text);
  return JSON.parse(text) as Payload;
}

function byId(payload: Payload, id: string): Contract {
  const found = payload.contracts.find((contract) => contract.id === id);
  assert.ok(found !== undefined, `contract ${id} is missing`);
  return found;
}

describe("getLoans", () => {
  describe("AT2: kinds come from the contract, with overdraft taken from type where kind lies", () => {
    const cases = [
      { id: "cheque-especial", type: "CHEQUE_ESPECIAL", kind: "LOAN", expected: "overdraft" },
      { id: "unarranged", type: "CREDITO_PESSOAL_SEM_CONSIGNACAO", kind: "UNARRANGED_ACCOUNT_OVERDRAFT", expected: "overdraft" },
      { id: "personal", type: "CREDITO_PESSOAL_SEM_CONSIGNACAO", kind: "LOAN", expected: "loan" },
      { id: "financing", type: "FINANCIAMENTO_HABITACIONAL_SFH", kind: "FINANCING", expected: "financing" },
      { id: "invoice", type: "DESCONTO_DUPLICATAS", kind: "INVOICE_FINANCING", expected: "invoiceFinancing" },
    ] as const;

    it("labels every contract with the mapped kind and the raw product type", async () => {
      const rows = cases.map(({ id, type, kind }) => loanRow(ACTIVE_LOAN, { id, type, kind }));

      const payload = await loansFrom({ "conn-1": rows }, { includeSettled: true });

      assert.deepEqual(
        payload.contracts.map(({ id, kind, productType }) => ({ id, kind, productType })).sort((left, right) => left.id.localeCompare(right.id)),
        cases.map(({ id, type, expected }) => ({ id, kind: expected, productType: type })).sort((left, right) => left.id.localeCompare(right.id)),
      );
    });

    for (const kind of ["LEASING", "constructor", "toString", "hasOwnProperty", "__proto__"]) {
      it(`reports a connection whose loan kind is ${JSON.stringify(kind)} as unavailable and keeps the others`, async () => {
        const payload = await loansFrom({
          "conn-1": [loanRow(ACTIVE_LOAN, { id: "odd-kind", kind })],
          "conn-2": [ACTIVE_LOAN],
        });

        assert.deepEqual(payload.contracts.map(({ id, connectionId }) => ({ id, connectionId })), [
          { id: ACTIVE_LOAN.id, connectionId: "conn-2" },
        ]);
        assert.equal(payload.unavailable.length, 1);
        assert.equal(payload.unavailable[0]?.connectionId, "conn-1");
        assert.equal(payload.unavailable[0]?.kind, "bad-response");
        assert.ok(payload.unavailable[0]?.message.includes(kind), payload.unavailable[0]?.message);
      });
    }
  });

  describe("AT3: a CET of zero is unknown, never 0%", () => {
    it("omits the CET and the effective rate of an overdraft that reports neither", async () => {
      const payload = await loansFrom({ "conn-1": [loanRow(OVERDRAFT, { outstanding: 250 })] });

      const overdraft = byId(payload, OVERDRAFT.id);
      assert.equal(overdraft.outstanding, "250.00");
      assert.equal("cetAnnualPercent" in overdraft, false);
      assert.equal("effectiveRate" in overdraft, false);
      assert.equal("balanceUpdatedAt" in overdraft, false);
      assert.equal("nextInstalmentAmount" in overdraft, false);
    });

    const cetCases = [
      { cet: 0.2, expected: "20" },
      { cet: 1.5, expected: "150" },
      { cet: 0.000001, expected: "0.0001" },
    ] as const;

    for (const { cet, expected } of cetCases) {
      it(`reports a wire CET of ${cet} as ${expected} percent`, async () => {
        const payload = await loansFrom({ "conn-1": [loanRow(ACTIVE_LOAN, { CET: cet })] });

        assert.equal(byId(payload, ACTIVE_LOAN.id).cetAnnualPercent, expected);
      });
    }
  });

  describe("AT4: settled contracts appear only with includeSettled, and the filters reach the request", () => {
    const network: LoanNetwork = { "conn-1": [SETTLED_LOAN, ACTIVE_LOAN], "conn-2": [OVERDRAFT] };

    it("hides the paid-off loan and the unused overdraft by default", async () => {
      const payload = await loansFrom(network);

      assert.deepEqual(payload.contracts.map(({ id }) => id), [ACTIVE_LOAN.id]);
      assert.equal(payload.totalContracts, 1);
    });

    it("returns every contract by contract end date with includeSettled, totalling outstanding balances", async () => {
      const payload = await loansFrom(network, { includeSettled: true });

      assert.deepEqual(payload.contracts.map(({ id }) => id), [SETTLED_LOAN.id, OVERDRAFT.id, ACTIVE_LOAN.id]);
      assert.deepEqual(payload.contracts.map(({ contractDueDate }) => contractDueDate), ["2026-06-10", "2027-01-15", "2027-04-10"]);
      assert.equal(payload.totalContracts, 3);
      assert.deepEqual(payload.totals, [{ currency: "BRL", outstanding: "1234.57" }]);
      assert.equal(byId(payload, SETTLED_LOAN.id).outstanding, "0.00");
    });

    for (const includeSettled of [false, true]) {
      it(`returns a contract with an unknown balance without counting it (includeSettled ${includeSettled})`, async () => {
        const unknown = loanRow(SETTLED_LOAN, { id: "unknown-balance", outstanding: null });

        const payload = await loansFrom({ "conn-1": [unknown, ACTIVE_LOAN] }, { includeSettled });

        assert.equal("outstanding" in byId(payload, "unknown-balance"), false);
        assert.deepEqual(payload.totals, [{ currency: "BRL", outstanding: "1234.57" }]);
      });
    }

    it("sends /loans requests for the requested connection only", async () => {
      const { isError, fetch } = await callGetLoans(network, { connectionId: "conn-2", includeSettled: true });

      assert.equal(isError, undefined);
      assert.deepEqual(loanRequests(fetch), ["/loans?itemId=conn-2&pageSize=500&page=1"]);
    });

    const invalidInputs = [
      { why: "a non-boolean includeSettled", input: { includeSettled: "yes" }, field: /includeSettled/u },
      { why: "an empty connectionId", input: { connectionId: "" }, field: /connectionId/u },
    ] as const;

    for (const { why, input, field } of invalidInputs) {
      it(`refuses ${why} before touching the provider`, async () => {
        const { isError, text, fetch } = await callGetLoans(network, input);

        assert.equal(isError, true);
        assert.match(text, /Invalid loans input/u);
        assert.match(text, field);
        assert.deepEqual(loanRequests(fetch), []);
      });
    }

    it("refuses an unconfigured connectionId before touching the provider", async () => {
      const { isError, text, fetch } = await callGetLoans(network, { connectionId: "conn-9" });

      assert.equal(isError, true);
      assert.match(text, /conn-9/u);
      assert.deepEqual(loanRequests(fetch), []);
    });
  });

  describe("AT5: a failing connection is reported without hiding the others", () => {
    it("returns the healthy connection's contracts and names the failed one", async () => {
      const payload = await loansFrom({ "conn-1": 500, "conn-2": [loanRow(OVERDRAFT, { outstanding: 80.5 })] });

      assert.deepEqual(payload.contracts.map(({ id }) => id), [OVERDRAFT.id]);
      assert.deepEqual(payload.totals, [{ currency: "BRL", outstanding: "80.50" }]);
      assert.deepEqual(payload.unavailable.map(({ connectionId, kind }) => ({ connectionId, kind })), [
        { connectionId: "conn-1", kind: "unavailable" },
      ]);
      assert.match(payload.unavailable[0]?.message ?? "", /500/u);
    });

    it("returns an error when every selected connection fails", async () => {
      const { isError, text } = await callGetLoans({ "conn-1": 500, "conn-2": 503 }, {});

      assert.equal(isError, true);
      assert.match(text, /no loan data could be collected/u);
    });
  });
});
