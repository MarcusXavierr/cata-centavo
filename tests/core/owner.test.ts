import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { OwnerIdentity } from "../../src/core/contracts.ts";
import { ownerCpf } from "../../src/core/owner.ts";

describe("ownerCpf", () => {
  const cases: readonly { readonly why: string; readonly identity: OwnerIdentity | null; readonly expected: string | null }[] = [
    { why: "a CPF of eleven digits", identity: { document: "12345678909", documentType: "CPF", taxNumber: null }, expected: "12345678909" },
    { why: "a punctuated CPF", identity: { document: "123.456.789-09", documentType: "CPF", taxNumber: null }, expected: "12345678909" },
    { why: "a CNPJ", identity: { document: "12345678000190", documentType: "CNPJ", taxNumber: null }, expected: null },
    { why: "a CPF of ten digits", identity: { document: "1234567890", documentType: "CPF", taxNumber: null }, expected: null },
    { why: "a CPF of twelve digits", identity: { document: "123456789091", documentType: "CPF", taxNumber: null }, expected: null },
    { why: "a CPF with no document", identity: { document: null, documentType: "CPF", taxNumber: null }, expected: null },
    { why: "a document with no type", identity: { document: "12345678909", documentType: null, taxNumber: null }, expected: null },
    { why: "no identity at all", identity: null, expected: null },
  ];

  for (const { why, identity, expected } of cases) {
    it(`returns ${String(expected)} for ${why}`, () => {
      assert.equal(ownerCpf(identity), expected);
    });
  }
});
