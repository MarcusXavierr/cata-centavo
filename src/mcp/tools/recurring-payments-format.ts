import { MAX_TRANSACTION_IDS, type RecurringDetection, type RecurringPayment } from "../../core/recurring-payments.ts";
import type { LoadResult } from "../../core/transactions.ts";
import { toDecimal } from "../format.ts";

type ResponseOptions = {
  readonly detection: RecurringDetection;
  readonly includeInactive: boolean;
  readonly dataThrough: ReadonlyMap<string, string>;
  readonly unavailable: LoadResult["unavailable"];
  readonly notice: string | undefined;
};

/** Converts detected recurrences and freshness metadata into the MCP response payload. */
export function serializeResponse(options: ResponseOptions): Readonly<Record<string, unknown>> {
  const visible = (payment: RecurringPayment): boolean => options.includeInactive || payment.status === "active";
  let unavailable: LoadResult["unavailable"] | undefined;
  if (options.unavailable.length > 0) {
    unavailable = options.unavailable;
  }
  return {
    debits: options.detection.debits.filter(visible).map(serializePayment),
    credits: options.detection.credits.filter(visible).map(serializePayment),
    dataThrough: [...options.dataThrough].map(([connectionId, through]) => ({ connectionId, through })),
    unavailable,
    notice: options.notice,
  };
}

function serializePayment(payment: RecurringPayment): Readonly<Record<string, unknown>> {
  let previousAmount: string | null = null;
  if (payment.previousAmountCents !== null) {
    previousAmount = toDecimal(payment.previousAmountCents);
  }
  return {
    name: payment.name,
    key: payment.key,
    cadence: payment.cadence,
    status: payment.status,
    currency: payment.currency,
    typicalAmount: toDecimal(payment.typicalAmountCents),
    latestAmount: toDecimal(payment.latestAmountCents),
    previousAmount,
    amountChanged: previousAmount !== null,
    lastDate: payment.lastDate,
    nextExpectedDate: payment.nextExpectedDate,
    occurrences: payment.occurrences,
    transactionIds: payment.transactionIds.slice(0, MAX_TRANSACTION_IDS),
    accountIds: payment.accountIds,
    category: payment.category,
  };
}
