import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { normalizeDescription } from "../../src/core/description.ts";
import { parseSearch, type TransactionSearch } from "../../src/core/transaction-search.ts";

describe("parseSearch", () => {
  const CASES: readonly { readonly input: string; readonly expected: TransactionSearch | null }[] = [
    { input: "ifood", expected: { kind: "text", term: "IFOOD" } },
    { input: "iFood *Restaurante", expected: { kind: "text", term: normalizeDescription("iFood *Restaurante") } },
    { input: "PAG*IFOOD", expected: { kind: "text", term: "IFOOD" } },
    { input: "Padaria São João", expected: { kind: "text", term: "PADARIA SAO JOAO" } },
    { input: "12.345.678/0001-90", expected: { kind: "document", document: "12345678000190" } },
    { input: "12345678000190", expected: { kind: "document", document: "12345678000190" } },
    { input: "123.456.789-09", expected: { kind: "document", document: "12345678909" } },
    { input: " 123 456 789 09 ", expected: { kind: "document", document: "12345678909" } },
    { input: "1234567890", expected: { kind: "text", term: normalizeDescription("1234567890") } },
    { input: "123456789012", expected: { kind: "text", term: normalizeDescription("123456789012") } },
    { input: "A1234567890", expected: { kind: "text", term: "A1234567890" } },
    { input: "1234567890A", expected: { kind: "text", term: "1234567890A" } },
    { input: "LTDA", expected: null },
    { input: "SA", expected: null },
    { input: "", expected: null },
    { input: "   ", expected: null },
  ];

  for (const { input, expected } of CASES) {
    it(`parses ${JSON.stringify(input)}`, () => {
      assert.deepEqual(parseSearch(input), expected);
    });
  }
});
