import type { Account, AccountType } from "../core/account.ts";
import { localDayOf } from "../core/date.ts";
import { normalizeDescription } from "../core/description.ts";
import type { Transaction } from "../core/transaction.ts";
import { ResponseShapeError } from "./errors.ts";
import { toCents } from "./money.ts";
import type { WireTransaction } from "./wire.ts";

function toDigits(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const digits = value.replace(/\D/gu, "");
  if (digits === "") {
    return null;
  }

  return digits;
}

function signFor(type: AccountType): 1 | -1 {
  switch (type) {
    case "BANK":
      return 1;
    case "CREDIT":
      return -1;
    default:
      throw new ResponseShapeError(`${type} accounts have no transaction feed on /v2/transactions`);
  }
}

function localDayOrThrow(value: string): string {
  try {
    return localDayOf(value);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new ResponseShapeError(`Pluggy returned an invalid transaction date: ${value}`);
    }
    throw error;
  }
}

type OriginalDetails = Pick<Transaction, "originalAmountCents" | "originalCurrency">;
type PaymentDetails = Pick<Transaction, "document" | "counterpartyName" | "paymentMethod">;
type CardDetails = Pick<
  Transaction,
  "mcc" | "billId" | "billForecastDate" | "instalmentNumber" | "instalmentTotal" | "purchaseDate" | "cardLastFour"
>;
type IdentityDetails = Pick<Transaction, "descriptionRaw" | "merchantBusinessName" | "merchantCnpj" | "merchantCnae">;

function originalDetails(wire: WireTransaction, sign: 1 | -1): OriginalDetails {
  const foreign = wire.amountInAccountCurrency !== null && wire.amountInAccountCurrency !== undefined;
  if (!foreign) {
    return { originalAmountCents: null, originalCurrency: null };
  }

  return { originalAmountCents: sign * toCents(wire.amount), originalCurrency: wire.currencyCode ?? null };
}

/**
 * The counterparty is the other side of the payment: who paid us on a credit,
 * whom we paid on a debit. The receiver of a credit is the account owner, so
 * reading it there would file every income under the user's own CPF.
 */
function paymentDetails(wire: WireTransaction, amountCents: number): PaymentDetails {
  if (wire.paymentData === null || wire.paymentData === undefined) {
    return { document: null, counterpartyName: null, paymentMethod: null };
  }

  const { payer, receiver, paymentMethod } = wire.paymentData;
  return { ...partyDetails(counterpartyOf(amountCents, payer, receiver)), paymentMethod: paymentMethod ?? null };
}

function counterpartyOf(amountCents: number, payer: Party | null | undefined, receiver: Party | null | undefined): Party | null | undefined {
  if (amountCents > 0) {
    return payer;
  }
  return receiver;
}

type Party = NonNullable<NonNullable<WireTransaction["paymentData"]>["receiver"]>;

function partyDetails(party: Party | null | undefined): Pick<PaymentDetails, "document" | "counterpartyName"> {
  if (party === null || party === undefined) {
    return { document: null, counterpartyName: null };
  }

  return {
    document: toDigits(party.documentNumber?.value),
    counterpartyName: party.name ?? null,
  };
}

type CardMetadata = NonNullable<WireTransaction["creditCardMetadata"]>;

function cardDetails(wire: WireTransaction): CardDetails {
  if (wire.creditCardMetadata === null || wire.creditCardMetadata === undefined) {
    return {
      mcc: null,
      billId: null,
      billForecastDate: null,
      instalmentNumber: null,
      instalmentTotal: null,
      purchaseDate: null,
      cardLastFour: null,
    };
  }

  return cardMetadataDetails(wire.creditCardMetadata);
}

function cardMetadataDetails(metadata: CardMetadata): CardDetails {
  return {
    mcc: mccOf(metadata.payeeMCC),
    billId: stringOrNull(metadata.billId),
    billForecastDate: stringOrNull(metadata.billForecastDate),
    instalmentNumber: numberOrNull(metadata.installmentNumber),
    instalmentTotal: numberOrNull(metadata.totalInstallments),
    purchaseDate: stringOrNull(metadata.purchaseDate),
    cardLastFour: lastFourDigits(metadata.cardNumber),
  };
}

/** Only the last four digits are ever kept, even if Pluggy one day sends the whole number. */
export function lastFourDigits(value: string | null | undefined): string | null {
  return toDigits(value)?.slice(-4) ?? null;
}

/**
 * The raw description and the merchant Pluggy's enrichment names. Blank text
 * becomes absence, so the details never show an empty value.
 */
function identityDetails(wire: WireTransaction): IdentityDetails {
  const descriptionRaw = textOrNull(wire.descriptionRaw);
  if (wire.merchant === null || wire.merchant === undefined) {
    return { descriptionRaw, merchantBusinessName: null, merchantCnpj: null, merchantCnae: null };
  }

  return {
    descriptionRaw,
    merchantBusinessName: textOrNull(wire.merchant.businessName),
    merchantCnpj: toDigits(wire.merchant.cnpj),
    merchantCnae: textOrNull(wire.merchant.cnae),
  };
}

/** `null` for a missing or blank value; anything else verbatim, untrimmed. */
function textOrNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value.trim() === "") {
    return null;
  }

  return value;
}

function mccOf(value: number | undefined): string | null {
  if (value === undefined) {
    return null;
  }

  return value.toString();
}

function stringOrNull(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }

  return value;
}

function numberOrNull(value: number | undefined): number | null {
  if (value === undefined) {
    return null;
  }

  return value;
}

/** One Pluggy transaction, in our vocabulary, with the sign normalized. */
export function toTransaction(wire: WireTransaction, account: Account): Transaction {
  const sign = signFor(account.type);
  const amountCents = sign * toCents(wire.amountInAccountCurrency ?? wire.amount);
  const original = originalDetails(wire, sign);
  const payment = paymentDetails(wire, amountCents);
  const card = cardDetails(wire);
  const identity = identityDetails(wire);

  return {
    ...original,
    ...payment,
    ...card,
    ...identity,
    id: wire.id,
    accountId: account.id,
    connectionId: account.connectionId,
    accountType: account.type,
    accountSubtype: account.subtype,
    occurredAt: wire.date,
    localDate: localDayOrThrow(wire.date),
    amountCents,
    currency: account.currency,
    description: wire.description,
    descriptionNorm: normalizeDescription(wire.description),
    categoryId: wire.categoryId ?? null,
    operationType: wire.operationType ?? null,
  };
}
