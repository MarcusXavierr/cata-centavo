import { z } from "zod";

import type { OwnerIdentity } from "../core/contracts.ts";

/**
 * `GET /identity` narrowed to the two fields the core uses. Pluggy also sends
 * the owner's name, emails, phones, addresses, birth date, relations and bank
 * accounts; Zod strips every key not named here, so none of it reaches the
 * core, the cache or a log line (ADR-0008).
 */
export const IDENTITY = z.object({
  document: z.string().nullish(),
  documentType: z.string().nullish(),
});

export type WireIdentity = z.infer<typeof IDENTITY>;

/** Pluggy punctuates the CPF (`000.000.000-00`); counterparty documents are digits. */
export function toOwnerIdentity(identity: WireIdentity): OwnerIdentity {
  return { document: digitsOrNull(identity.document), documentType: identity.documentType ?? null };
}

function digitsOrNull(value: string | null | undefined): string | null {
  const digits = value?.replace(/\D/gu, "") ?? "";
  if (digits === "") {
    return null;
  }
  return digits;
}
