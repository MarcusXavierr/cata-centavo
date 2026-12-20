import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { TransactionReader } from "../../../src/core/transactions.ts";
import { GET_TRANSACTION_DETAILS_DESCRIPTION, handleGetTransactionDetails } from "../../../src/mcp/tools/transaction-details.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import { account, connection } from "../../fakes/fake-bank.ts";
import { fakeSource } from "../../fakes/fake-source.ts";
import { derived } from "../../fakes/transaction-builder.ts";

function depsWith(rows: readonly ReturnType<typeof derived>[]): ToolDeps {
  const source = fakeSource({ connections: [connection("conn-1")], accounts: { "conn-1": [account("acc-1")] } });
  const reader: TransactionReader = {
    load: async () => ({ accounts: [account("acc-1")], unavailable: [] }),
    query: () => [],
    byIds: (ids) => rows.filter((row) => ids.includes(row.id)),
    flagMatch: () => [],
    cardRows: () => [],
    dataThrough: () => new Map(),
    cardsSeen: () => [],
    bills: () => null,
    billPayments: () => [],
  };
  return { source, reader, writer: source.writer, clock: { now: () => new Date("2026-07-01T12:00:00.000Z") }, log: fakeLogger() };
}


function textOf(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  const first = result.content[0];
  assert.ok(first !== undefined);
  assert.equal(first.type, "text");
  assert.ok(first.text !== undefined);
  return first.text;
}

function seededRows(): readonly ReturnType<typeof derived>[] {
  return [
    derived({
      id: "t-card-1",
      accountType: "CREDIT",
      accountSubtype: "CREDIT_CARD",
      amountCents: -8_990,
      description: "Original description",
      descriptionNorm: "ORIGINAL DESCRIPTION",
      document: "12345678000199",
      counterpartyName: "Shop Ltda",
      paymentMethod: "CREDIT",
      mcc: "5411",
      billId: "bill-1",
      instalmentNumber: 3,
      instalmentTotal: 12,
      purchaseDate: "2026-04-15",
    }),
    derived({ id: "t-bank-1", instalmentNumber: null, instalmentTotal: null }),
    derived({
      id: "t-card-foreign",
      accountType: "CREDIT",
      amountCents: -2_500,
      originalAmountCents: -2_000,
      originalCurrency: "USD",
    }),
  ];
}

describe("getTransactionDetails", () => {
  it("returns our field names, not Pluggy's", async () => {
    const result = await handleGetTransactionDetails(depsWith(seededRows()), { ids: ["t-card-1"] });
    const [detail] = JSON.parse(textOf(result)).transactions;

    assert.equal(detail.paymentData, undefined);
    assert.equal(detail.creditCardMetadata, undefined);
    assert.equal(detail.instalment.number, 3);
    assert.equal(detail.instalment.total, 12);
    assert.equal(detail.counterparty.document, "12345678000199");
    assert.equal(detail.counterparty.name, "Shop Ltda");
  });

  it("reports the derived category and where it came from, beside the leaf", async () => {
    const rows = [derived({ id: "t-1", categoryId: "11010000", category: "11000000", categorySrc: "learned" })];
    const result = await handleGetTransactionDetails(depsWith(rows), { ids: ["t-1"] });
    const [detail] = JSON.parse(textOf(result)).transactions;

    assert.equal(detail.category, "11000000");
    assert.equal(detail.categorySrc, "learned");
    assert.equal(detail.categoryId, "11010000");
  });

  it("reports the subcategory with its label in both languages", async () => {
    const rows = [derived({ id: "t-1", categoryId: "19010000" })];
    const result = await handleGetTransactionDetails(depsWith(rows), { ids: ["t-1"] });
    const [detail] = JSON.parse(textOf(result)).transactions;

    assert.deepEqual(detail.subcategory, {
      id: "19010000",
      label: { pt: "Táxi e transporte privado urbano", en: "Taxi and ride-hailing" },
    });
  });

  it("omits the subcategory key when the category is only a group", async () => {
    const rows = [derived({ id: "t-1", categoryId: "19000000" })];
    const result = await handleGetTransactionDetails(depsWith(rows), { ids: ["t-1"] });
    const [detail] = JSON.parse(textOf(result)).transactions;

    assert.equal("subcategory" in detail, false);
  });

  it("returns money as a decimal string", async () => {
    const result = await handleGetTransactionDetails(depsWith(seededRows()), { ids: ["t-card-1"] });

    assert.equal(JSON.parse(textOf(result)).transactions[0].amount, "-89.90");
  });

  it("omits the instalment block entirely when there is none", async () => {
    const result = await handleGetTransactionDetails(depsWith(seededRows()), { ids: ["t-bank-1"] });

    assert.equal(JSON.parse(textOf(result)).transactions[0].instalment, undefined);
  });

  it("reports the original amount on a foreign purchase", async () => {
    const result = await handleGetTransactionDetails(depsWith(seededRows()), { ids: ["t-card-foreign"] });
    const [detail] = JSON.parse(textOf(result)).transactions;

    assert.equal(detail.original.amount, "-20.00");
    assert.equal(detail.original.currency, "USD");
  });

  it("names an unknown id rather than dropping it", async () => {
    const result = await handleGetTransactionDetails(depsWith(seededRows()), { ids: ["t-card-1", "nope"] });

    assert.equal(result.isError, true);
    assert.match(textOf(result), /nope/u);
  });

  const ID_COUNT_CASES: readonly { readonly name: string; readonly count: number; readonly ok: boolean }[] = [
    { name: "one id", count: 1, ok: true },
    { name: "the cap itself", count: 20, ok: true },
    { name: "one over the cap", count: 21, ok: false },
    { name: "none", count: 0, ok: false },
  ];

  for (const { name, count, ok } of ID_COUNT_CASES) {
    it(`enforces the id count: ${name}`, async () => {
      const ids = Array.from({ length: count }, (_, index) => `t-${index}`);
      const result = await handleGetTransactionDetails(depsWith(ids.map((id) => derived({ id }))), { ids });

      assert.equal(result.isError !== true, ok);
    });
  }

  const IDENTITY_CASES: readonly {
    readonly name: string;
    readonly row: Partial<ReturnType<typeof derived>>;
    readonly key: string;
    readonly expected: unknown;
  }[] = [
    { name: "a card purchase shows the card's last four", row: { cardLastFour: "0042" }, key: "card", expected: { lastFour: "0042" } },
    { name: "a row with no card omits the card", row: { cardLastFour: null }, key: "card", expected: undefined },
    { name: "a row with no merchant omits the merchant", row: {}, key: "merchant", expected: undefined },
    { name: "a merchant shows only the members Pluggy sent", row: { merchantCnae: "4711302" }, key: "merchant", expected: { cnae: "4711302" } },
    {
      name: "a merchant shows all three members when Pluggy sent them",
      row: { merchantBusinessName: "EXEMPLO COMERCIO LTDA", merchantCnpj: "12345678000195", merchantCnae: "4711302" },
      key: "merchant",
      expected: { businessName: "EXEMPLO COMERCIO LTDA", cnpj: "12345678000195", cnae: "4711302" },
    },
    { name: "a row with no raw description omits it", row: { descriptionRaw: null }, key: "descriptionRaw", expected: undefined },
    { name: "a raw description equal to the description is omitted", row: { description: "VINDI *EXEMPLO", descriptionRaw: "VINDI *EXEMPLO" }, key: "descriptionRaw", expected: undefined },
    { name: "a raw description that differs is shown verbatim", row: { description: "VINDI *EXEMPLO", descriptionRaw: "VINDI*EXEMPLO COM 01/03" }, key: "descriptionRaw", expected: "VINDI*EXEMPLO COM 01/03" },
  ];

  for (const { name, row, key, expected } of IDENTITY_CASES) {
    it(`shows each identity block only when there is something in it: ${name}`, async () => {
      const result = await handleGetTransactionDetails(depsWith([derived({ id: "t-1", ...row })]), { ids: ["t-1"] });
      const [detail] = JSON.parse(textOf(result)).transactions;

      if (expected === undefined) {
        assert.equal(key in detail, false);
        return;
      }
      assert.deepEqual(detail[key], expected);
    });
  }

  it("tells the agent about the card, the merchant and the raw description, and that each may be omitted", () => {
    for (const term of ["card", "lastFour", "merchant", "descriptionRaw", "omitted"]) {
      assert.match(GET_TRANSACTION_DETAILS_DESCRIPTION, new RegExp(term, "u"), term);
    }
    assert.doesNotMatch(GET_TRANSACTION_DETAILS_DESCRIPTION, new RegExp(`get${"Transactions"}\\b`, "u"));
  });

  it("refuses duplicate ids rather than returning a row twice", async () => {
    const result = await handleGetTransactionDetails(depsWith(seededRows()), { ids: ["t-card-1", "t-card-1"] });

    assert.equal(result.isError, true);
  });
});
