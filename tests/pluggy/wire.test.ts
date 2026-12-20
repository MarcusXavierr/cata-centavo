import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ACTIVE_LOAN, loanRow, OVERDRAFT, SETTLED_LOAN } from "../fakes/pluggy-loans.ts";
import { IDENTITY_SECRETS, identityBody } from "../fakes/pluggy-identity.ts";
import { IDENTITY, toOwnerIdentity } from "../../src/pluggy/identity.ts";
import { LOAN_PAGE } from "../../src/pluggy/loan-wire.ts";
import { BILL, CONSENT_PAGE, INVESTMENT_PAGE, ITEM, parseCategoryPage, TRANSACTION_PAGE } from "../../src/pluggy/wire.ts";

function consentFixture(): unknown {
  return JSON.parse(readFileSync(new URL("../fixtures/consent.json", import.meta.url), "utf8"));
}

function investmentBody(id: string, overrides: Record<string, unknown> = {}): unknown {
  return {
    id,
    name: `Investment ${id}`,
    balance: 123.45,
    currencyCode: "BRL",
    type: "CDB",
    ...overrides,
  };
}

test("the category page refuses to be one of several", () => {
  assert.throws(() => parseCategoryPage({ results: [], total: 900, totalPages: 2, page: 1 }), /totalPages/u);
});

test("the category page accepts a single page", () => {
  assert.deepEqual(parseCategoryPage({ results: [], total: 0, totalPages: 1, page: 1 }), []);
});

test("transaction receiver names may be null on live Pluggy rows", () => {
  assert.doesNotThrow(() => TRANSACTION_PAGE.parse({
    results: [{
      id: "transaction-1",
      accountId: "account-1",
      date: "2026-06-20T03:00:00.000Z",
      description: "Transfer",
      amount: 10,
      paymentData: { receiver: { name: null } },
    }],
    next: null,
  }));
});

test("PIX receiver documentNumber may be null on live Pluggy rows", () => {
  assert.doesNotThrow(() => TRANSACTION_PAGE.parse({
    results: [{
      id: "transaction-1",
      accountId: "account-1",
      date: "2026-06-20T03:00:00.000Z",
      description: "Pix recebido",
      amount: 10,
      paymentData: { receiver: { name: "MARIA SILVA", documentNumber: null } },
    }],
    next: null,
  }));
});

function operationTypeRow(extra: Record<string, unknown>): unknown {
  return {
    results: [{
      id: "transaction-1",
      accountId: "account-1",
      date: "2026-06-20T03:00:00.000Z",
      description: "Dinheiro reservado",
      amount: -10,
      ...extra,
    }],
    next: null,
  };
}

test("a transaction's operation code is a string Pluggy may omit or send as null", () => {
  assert.equal(TRANSACTION_PAGE.parse(operationTypeRow({ operationType: "TRANSFERENCIA_SALDO_RESERVADO" })).results[0]?.operationType, "TRANSFERENCIA_SALDO_RESERVADO");
  assert.doesNotThrow(() => TRANSACTION_PAGE.parse(operationTypeRow({})));
  assert.doesNotThrow(() => TRANSACTION_PAGE.parse(operationTypeRow({ operationType: null })));
});

test("a transaction whose operation code is not a string fails the page", () => {
  assert.throws(() => TRANSACTION_PAGE.parse(operationTypeRow({ operationType: 42 })));
});

test("a transaction's merchant parses whether Pluggy sends it null, omits it or fills it", () => {
  const merchant = { name: "EXEMPLO", businessName: "EXEMPLO COMERCIO LTDA", cnpj: "12.345.678/0001-95", cnae: "4711302", category: "Supermercados" };

  assert.equal(TRANSACTION_PAGE.parse(operationTypeRow({ merchant: null })).results[0]?.merchant, null);
  assert.equal(TRANSACTION_PAGE.parse(operationTypeRow({})).results[0]?.merchant, undefined);
  assert.deepEqual(TRANSACTION_PAGE.parse(operationTypeRow({ merchant })).results[0]?.merchant, {
    businessName: "EXEMPLO COMERCIO LTDA",
    cnpj: "12.345.678/0001-95",
    cnae: "4711302",
  });
});

test("a merchant whose members Pluggy sends as null still parses", () => {
  assert.doesNotThrow(() => TRANSACTION_PAGE.parse(operationTypeRow({ merchant: { businessName: null, cnpj: null, cnae: null } })));
});

test("a merchant whose CNPJ is not a string fails the page", () => {
  assert.throws(() => TRANSACTION_PAGE.parse(operationTypeRow({ merchant: { cnpj: 12345678000195 } })));
});

test("a credit's payer parses next to its receiver", () => {
  const page = TRANSACTION_PAGE.parse({
    results: [{
      id: "transaction-1",
      accountId: "account-1",
      date: "2026-06-20T03:00:00.000Z",
      description: "Pix recebido",
      amount: 10,
      paymentData: {
        payer: { name: "FULANO", documentNumber: { value: "987.654.321-00", type: "CPF" } },
        receiver: null,
      },
    }],
    next: null,
  });

  assert.equal(page.results[0]?.paymentData?.payer?.documentNumber?.value, "987.654.321-00");
});

test("the identity schema keeps the document, its type and the tax number and drops every other field", () => {
  const parsed = IDENTITY.parse(identityBody());

  assert.deepEqual(parsed, { document: "123.456.789-09", documentType: "CPF", taxNumber: "123.456.789-09" });
  const serialized = JSON.stringify(parsed);
  for (const secret of Object.values(IDENTITY_SECRETS)) {
    assert.equal(serialized.includes(secret), false, secret);
  }
});

test("the identity schema accepts a missing document", () => {
  assert.equal(IDENTITY.parse(identityBody({ document: null })).document, null);
});

test("an owner identity carries the document as digits", () => {
  assert.deepEqual(toOwnerIdentity(IDENTITY.parse(identityBody())), { document: "12345678909", documentType: "CPF", taxNumber: "12345678909" });
  assert.deepEqual(
    toOwnerIdentity(IDENTITY.parse(identityBody({ document: null, documentType: null, taxNumber: null }))),
    { document: null, documentType: null, taxNumber: null },
  );
  assert.deepEqual(
    toOwnerIdentity(IDENTITY.parse(identityBody({ document: "--", documentType: "CPF", taxNumber: "12.345.678/0001-90" }))),
    { document: null, documentType: "CPF", taxNumber: "12345678000190" },
  );
});

test("the consent page parses a real-shaped body", () => {
  const parsed = CONSENT_PAGE.parse(consentFixture());

  assert.deepEqual(parsed.results[0], {
    id: "consent-fixture",
    expiresAt: null,
    revokedAt: null,
    products: [
      "ACCOUNTS",
      "CREDIT_CARDS",
      "TRANSACTIONS",
      "IDENTITY",
      "INVESTMENTS",
      "LOANS",
      "FINANCINGS",
      "INVOICE_FINANCINGS",
      "CREDIT_CARDS_BILLS",
    ],
  });
});

test("the consent's own itemId is dropped rather than kept, since it belongs to a different item", () => {
  const parsed = CONSENT_PAGE.parse(consentFixture());

  assert.equal("itemId" in parsed.results[0]!, false);
});

test("an unknown extra key on a consent is dropped rather than rejected", () => {
  const raw = consentFixture() as { results: unknown[] };
  const withExtra = {
    ...raw,
    results: [{ ...(raw.results[0] as Record<string, unknown>), unexpectedField: "surprise" }],
  };

  assert.doesNotThrow(() => CONSENT_PAGE.parse(withExtra));
});

test("ITEM still parses without consecutiveFailedLoginAttempts", () => {
  assert.doesNotThrow(() =>
    ITEM.parse({
      id: "item-1",
      connector: { name: "Nubank" },
      status: "UPDATED",
      executionStatus: "SUCCESS",
      lastUpdatedAt: "2026-07-25T09:00:00.000Z",
    }),
  );
});

test("the investment page parses the required position fields", () => {
  const parsed = INVESTMENT_PAGE.parse({
    total: 1,
    totalPages: 1,
    page: 1,
    results: [investmentBody("investment-1")],
  });

  assert.deepEqual(parsed.results[0], {
    id: "investment-1",
    name: "Investment investment-1",
    balance: 123.45,
    currencyCode: "BRL",
    type: "CDB",
  });
});

test("the investment page accepts omitted and null optional position fields", () => {
  assert.doesNotThrow(() => INVESTMENT_PAGE.parse({
    total: 1,
    totalPages: 1,
    page: 1,
    results: [investmentBody("omitted")],
  }));

  assert.doesNotThrow(() => INVESTMENT_PAGE.parse({
    total: 1,
    totalPages: 1,
    page: 1,
    results: [investmentBody("null", { subtype: null, quantity: null, amount: null, status: null })],
  }));
});

test("the investment page drops nested transactions", () => {
  const parsed = INVESTMENT_PAGE.parse({
    total: 1,
    totalPages: 1,
    page: 1,
    results: [investmentBody("investment-1", { transactions: [{ id: "transaction-1" }] })],
  });

  assert.equal("transactions" in parsed.results[0]!, false);
});

function loansFixture(): unknown {
  return JSON.parse(readFileSync(new URL("../fixtures/loans-page.json", import.meta.url), "utf8"));
}

test("the loan page parses the synthetic fixture with the fields the mapper reads", () => {
  const parsed = LOAN_PAGE.parse(loansFixture());

  assert.deepEqual(parsed.results.map(({ id }) => id), [SETTLED_LOAN.id, ACTIVE_LOAN.id, OVERDRAFT.id]);
  assert.deepEqual(parsed.results[2], {
    id: OVERDRAFT.id,
    productName: "Overdraft line",
    type: "CHEQUE_ESPECIAL",
    kind: "LOAN",
    contractAmount: 500,
    currencyCode: "BRL",
    dueDate: "2027-01-15T03:00:00.000Z",
    CET: 0,
    nextInstallmentAmount: null,
    installments: { totalNumberOfInstallments: 0, paidInstallments: 0, dueInstallments: 0, pastDueInstallments: 0 },
    payments: { contractOutstandingBalance: 0, contractOutstandingBalanceUpdatedAt: null },
    interestRates: [{ taxType: "NOMINAL", taxPeriodicity: "YEARLY", preFixedRate: 12.34567, referentialRateIndexerType: "PRE_FIXADO" }],
  });
});

test("the loan page accepts a contract whose outstanding balance is unknown", () => {
  assert.doesNotThrow(() => LOAN_PAGE.parse({ total: 1, totalPages: 1, page: 1, results: [loanRow(ACTIVE_LOAN, { outstanding: null })] }));
});

test("the loan page rejects a contract missing a required field", () => {
  const withoutDueDate = Object.fromEntries(Object.entries(ACTIVE_LOAN).filter(([key]) => key !== "dueDate"));

  assert.throws(() => LOAN_PAGE.parse({ total: 1, totalPages: 1, page: 1, results: [withoutDueDate] }), /dueDate/u);
});

function billBody(payments: readonly unknown[], financeCharges: readonly unknown[] = []): unknown {
  return { id: "bill-1", dueDate: "2026-12-10T03:00:00.000Z", totalAmount: 300, financeCharges, payments };
}

test("a bill's payment keeps the id, date and mode the bill-payment rule reads", () => {
  const parsed = BILL.parse(billBody([
    { id: "pay-1", amount: 120.5, currencyCode: "BRL", paymentDate: "2026-11-22T03:00:00.000Z", paymentMode: "BANK_SLIP", valueType: "OTHER" },
  ]));

  assert.deepEqual(parsed.payments, [{ id: "pay-1", amount: 120.5, paymentDate: "2026-11-22T03:00:00.000Z", paymentMode: "BANK_SLIP" }]);
});

test("a bill's payment parses with its id, date and mode absent or null", () => {
  assert.doesNotThrow(() => BILL.parse(billBody([{ amount: 10 }, { amount: 5, id: null, paymentDate: null, paymentMode: null }])));
});

test("a bill's payment with a date that is not text refuses the page", () => {
  assert.throws(() => BILL.parse(billBody([{ id: "pay-1", amount: 10, paymentDate: 42 }])), /paymentDate/u);
});

test("a bill's finance charges still parse without an id", () => {
  assert.doesNotThrow(() => BILL.parse(billBody([], [{ amount: 1.5 }])));
});
