import type { Connection } from "../core/contracts.ts";
import { LOAN_KINDS, type EffectiveRate, type LoanContract, type LoanKind } from "../core/loan.ts";
import { ResponseShapeError } from "./errors.ts";
import type { WireLoan } from "./loan-wire.ts";
import { utcDayOf } from "./mapper.ts";
import { fractionToPercent, toCents } from "./money.ts";

/**
 * Where Pluggy's loan vocabulary stops (ADR 0004). Pluggy labels the overdraft
 * `kind: LOAN` and tells it apart only by `type: CHEQUE_ESPECIAL`, reports an
 * unknown CET as `0`, and keeps the count of instalments still to pay in
 * `dueInstallments` while `contractRemainingNumber` reads `0` on an open loan.
 * Nothing past this file knows any of that.
 */
export function toLoan(row: WireLoan, connection: Connection): LoanContract {
  return {
    id: row.id,
    connectionId: connection.id,
    institution: connection.institution,
    productName: row.productName,
    productType: row.type,
    kind: toLoanKind(row.type, row.kind),
    currency: row.currencyCode,
    contractAmountCents: toCents(row.contractAmount),
    outstandingCents: toNullableCents(row.payments.contractOutstandingBalance),
    balanceUpdatedAt: toNullableDate(row.payments.contractOutstandingBalanceUpdatedAt),
    nextInstalmentAmountCents: toNullableCents(row.nextInstallmentAmount),
    contractDueDate: utcDayOf(row.dueDate, "loan due date"),
    instalments: {
      total: row.installments.totalNumberOfInstallments,
      paid: row.installments.paidInstallments,
      remaining: row.installments.dueInstallments,
      overdue: row.installments.pastDueInstallments,
    },
    cetAnnualPercent: toCetPercent(row.CET),
    effectiveRate: toEffectiveRate(row.interestRates),
  };
}

// A Map, not an object: a wire kind such as `constructor` must not find an inherited member.
const KIND_BY_WIRE: ReadonlyMap<string, LoanKind> = new Map([
  ["LOAN", LOAN_KINDS.loan],
  ["FINANCING", LOAN_KINDS.financing],
  ["INVOICE_FINANCING", LOAN_KINDS.invoiceFinancing],
  ["UNARRANGED_ACCOUNT_OVERDRAFT", LOAN_KINDS.overdraft],
]);

function toLoanKind(type: string, kind: string): LoanKind {
  const mapped = KIND_BY_WIRE.get(kind);
  if (mapped === undefined) {
    throw new ResponseShapeError(`Pluggy returned an unrecognised loan kind: ${kind}`);
  }
  if (type === "CHEQUE_ESPECIAL") {
    return LOAN_KINDS.overdraft;
  }
  return mapped;
}

function toCetPercent(cet: number): string | null {
  if (cet === 0) {
    return null;
  }
  return fractionToPercent(cet);
}

function toEffectiveRate(rates: WireLoan["interestRates"]): EffectiveRate | null {
  const effective = rates.find((rate) => rate.taxType === "EFFECTIVE");
  if (effective === undefined) {
    return null;
  }
  return {
    periodicity: effective.taxPeriodicity,
    fixedPercent: fractionToPercent(effective.preFixedRate),
    indexer: effective.referentialRateIndexerType,
  };
}

function toNullableCents(value: number | null): number | null {
  if (value === null) {
    return null;
  }
  return toCents(value);
}

function toNullableDate(value: string | null): Date | null {
  if (value === null) {
    return null;
  }
  return new Date(value);
}
