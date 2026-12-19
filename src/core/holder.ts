import type { Bank, Logger, OwnerIdentity } from "./contracts.ts";

/** Who a connection belongs to: a person (PF) or a company (PJ). Its cards and accounts share it. */
export const HOLDERS = {
  person: "person",
  company: "company",
} as const;

export type Holder = (typeof HOLDERS)[keyof typeof HOLDERS];

const CPF_DIGITS = 11;
const CNPJ_DIGITS = 14;

/**
 * A connection's holder, from its owner's identity, or `null` when neither
 * document is a CPF or a CNPJ.
 *
 * A company connection reached through MeuPluggy names the person who
 * represents it in `document` and the company in `taxNumber`, so a CNPJ in
 * either field wins over the CPF (ADR-0022).
 */
export function holderOf(identity: OwnerIdentity | null): Holder | null {
  if (identity === null) {
    return null;
  }
  if (carries(identity, CNPJ_DIGITS)) {
    return HOLDERS.company;
  }
  if (carries(identity, CPF_DIGITS)) {
    return HOLDERS.person;
  }
  return null;
}

function carries(identity: OwnerIdentity, digits: number): boolean {
  return identity.taxNumber?.length === digits || identity.document?.length === digits;
}

/**
 * One identity request per connection, all at once. A failure only warns: the
 * connection's accounts are listed without a holder rather than not at all.
 */
export async function connectionHolders(
  bank: Bank,
  connectionIds: readonly string[],
  log: Logger,
): Promise<ReadonlyMap<string, Holder | null>> {
  const entries = await Promise.all(
    connectionIds.map(async (connectionId) => [connectionId, await holderFor(bank, connectionId, log)] as const),
  );
  return new Map(entries);
}

function holderFor(bank: Bank, connectionId: string, log: Logger): Promise<Holder | null> {
  return bank.getIdentity(connectionId).then(holderOf, (err: unknown) => {
    log.warn({ connectionId, err }, "Identity unavailable, the connection's accounts carry no holder");
    return null;
  });
}
