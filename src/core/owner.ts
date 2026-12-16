import type { Bank, Logger, OwnerIdentity } from "./contracts.ts";

const CPF_DIGITS = 11;

/**
 * The owner's CPF as a counterparty document would carry it, or `null`.
 *
 * Only a CPF counts: a company connection's CNPJ is a business, and a
 * transfer to it is not money moving between one person's own accounts.
 * Anything else, missing or malformed, yields `null` and nothing is stored.
 */
export function ownerCpf(identity: OwnerIdentity | null): string | null {
  if (identity?.documentType !== "CPF" || identity.document === null) {
    return null;
  }

  const digits = identity.document.replace(/\D/gu, "");
  if (digits.length !== CPF_DIGITS) {
    return null;
  }
  return digits;
}

/** The owner's CPF for a connection, or `null` when unknown. Never rejects. */
export type OwnerOf = (connectionId: string) => Promise<string | null>;

/**
 * One identity request per connection per load, however many of its accounts
 * walk. A failure only warns: the walk goes on, and a CPF stored on an earlier
 * load keeps classifying rows.
 */
export function ownerLookup(bank: Bank, log: Logger): OwnerOf {
  const asked = new Map<string, Promise<string | null>>();

  return (connectionId) => {
    const existing = asked.get(connectionId);
    if (existing !== undefined) {
      return existing;
    }

    const owner = bank.getIdentity(connectionId).then(ownerCpf, (err: unknown) => {
      log.warn({ connectionId, err }, "Identity unavailable, self-transfers by CPF use what is stored");
      return null;
    });
    asked.set(connectionId, owner);
    return owner;
  };
}
