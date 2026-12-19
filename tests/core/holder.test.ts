import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { OwnerIdentity } from "../../src/core/contracts.ts";
import { connectionHolders, holderOf, type Holder } from "../../src/core/holder.ts";
import { fakeBank } from "../fakes/fake-bank.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";

const CPF = "12345678909";
const CNPJ = "12345678000190";

function identity(document: string | null, documentType: string | null, taxNumber: string | null): OwnerIdentity {
  return { document, documentType, taxNumber };
}

describe("holderOf", () => {
  const cases: readonly { readonly why: string; readonly identity: OwnerIdentity | null; readonly expected: Holder | null }[] = [
    { why: "a personal connection with no tax number", identity: identity(CPF, "CPF", null), expected: "person" },
    { why: "a personal connection whose tax number is the CPF", identity: identity(CPF, "CPF", CPF), expected: "person" },
    { why: "a company connection naming its representative's CPF", identity: identity(CPF, "CPF", CNPJ), expected: "company" },
    { why: "a company connection whose document is the CNPJ", identity: identity(CNPJ, "CNPJ", null), expected: "company" },
    { why: "an identity with no document at all", identity: identity(null, null, null), expected: null },
    { why: "a document of neither length", identity: identity("1234567890", "CPF", null), expected: null },
    { why: "no identity", identity: null, expected: null },
  ];

  for (const { why, identity: given, expected } of cases) {
    it(`returns ${String(expected)} for ${why}`, () => {
      assert.equal(holderOf(given), expected);
    });
  }
});

describe("connectionHolders", () => {
  it("asks each connection once and maps it to its holder", async () => {
    const bank = fakeBank({
      identities: { "conn-pf": identity(CPF, "CPF", null), "conn-pj": identity(CPF, "CPF", CNPJ) },
    });

    const holders = await connectionHolders(bank, ["conn-pf", "conn-pj", "conn-none"], fakeLogger());

    assert.deepEqual([...holders], [["conn-pf", "person"], ["conn-pj", "company"], ["conn-none", null]]);
    assert.deepEqual(bank.calls, ["identity:conn-pf", "identity:conn-pj", "identity:conn-none"]);
  });

  it("leaves a connection whose identity fails without a holder, and warns", async () => {
    const bank = fakeBank({ unreachableIdentity: ["conn-1"] });
    const log = fakeLogger();

    const holders = await connectionHolders(bank, ["conn-1"], log);

    assert.equal(holders.get("conn-1"), null);
    const warnings = log.lines.filter((line) => line.level === "warn");
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0]?.fields["connectionId"], "conn-1");
  });
});
