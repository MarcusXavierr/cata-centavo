import { isDocument } from "./counterparty.ts";
import { normalizeDescription } from "./description.ts";

/**
 * A search term, already reduced to the form the cache stores.
 *
 * Text matches as a substring of `description_norm`, which `normalizeDescription`
 * wrote, so both sides pass through the same function. A CPF or CNPJ matches
 * `document` exactly and never the description (ADR-0003).
 */
export type TransactionSearch =
  | { readonly kind: "text"; readonly term: string }
  | { readonly kind: "document"; readonly document: string };

const DOCUMENT_PUNCTUATION = /[.\-/\s]/gu;
const DIGITS_ONLY = /^\d+$/u;

/**
 * Reads what a person typed as either a document or a description fragment.
 *
 * Returns `null` when nothing is left to match: `normalizeDescription("LTDA")`
 * is `""`, and an empty substring would match every row.
 */
export function parseSearch(input: string): TransactionSearch | null {
  const digits = input.replace(DOCUMENT_PUNCTUATION, "");
  if (DIGITS_ONLY.test(digits) && isDocument(digits)) {
    return { kind: "document", document: digits };
  }
  const term = normalizeDescription(input);
  if (term === "") {
    return null;
  }
  return { kind: "text", term };
}
