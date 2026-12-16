import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CategoryWriter } from "../../../src/core/contracts.ts";
import { handleSetCategory, handleSetCounterpartyCategory } from "../../../src/mcp/tools/set-category.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";

function fakeWriter(overrides: Partial<CategoryWriter> = {}): CategoryWriter {
  return {
    setCategory: () => ({ updated: 1, unknownIds: [] }),
    setCounterpartyCategory: () => ({ affected: 5 }),
    ...overrides,
  };
}

function textOf(res: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  const first = res.content[0];
  assert.ok(first !== undefined && first.type === "text" && first.text !== undefined);
  return first.text;
}

describe("setCategory tool", () => {
  it("refuses bad category ids", async () => {
    const deps = {
      source: { ok: true as const, connections: [], bank: {} as never, toFailure: () => ({ kind: "unavailable" as const, message: "" }), reader: {} as never, writer: fakeWriter() },
      log: fakeLogger(),
      reader: null,
      writer: fakeWriter(),
      clock: { now: () => new Date() },
    };

    const res = await handleSetCategory(deps, { transactionIds: ["t1"], category: "not-a-category" });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /must be a category id from the tree/i);
  });

  it("returns configuration problems when source is not ok", async () => {
    const deps = {
      source: { ok: false as const, problems: ["no config"] },
      log: fakeLogger(),
      reader: null,
      writer: null,
      clock: { now: () => new Date() },
    };

    const res = await handleSetCategory(deps, { transactionIds: ["t1"], category: "01000000" });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /no config/);
  });

  it("calls writer.setCategory and returns JSON result", async () => {
    let calledWith: unknown = null;
    const writer = fakeWriter({
      setCategory: (ids, cat) => {
        calledWith = { ids, cat };
        return { updated: 2, unknownIds: ["t-unk"] };
      },
    });

    const deps = {
      source: { ok: true as const, connections: [], bank: {} as never, toFailure: () => ({ kind: "unavailable" as const, message: "" }), reader: {} as never, writer },
      log: fakeLogger(),
      reader: null,
      writer,
      clock: { now: () => new Date() },
    };

    const res = await handleSetCategory(deps, { transactionIds: ["t1", "t2", "t-unk"], category: "01000000" });
    assert.equal(res.isError, undefined);
    assert.deepEqual(calledWith, { ids: ["t1", "t2", "t-unk"], cat: "01000000" });
    assert.deepEqual(JSON.parse(textOf(res)), { updated: 2, unknownIds: ["t-unk"] });
  });
});

describe("setCounterpartyCategory tool", () => {
  it("refuses bad category ids", async () => {
    const deps = {
      source: { ok: true as const, connections: [], bank: {} as never, toFailure: () => ({ kind: "unavailable" as const, message: "" }), reader: {} as never, writer: fakeWriter() },
      log: fakeLogger(),
      reader: null,
      writer: fakeWriter(),
      clock: { now: () => new Date() },
    };

    const res = await handleSetCounterpartyCategory(deps, { document: "12345678000190", category: "bad-cat" });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /must be a category id from the tree/i);
  });

  it("refuses bad document strings", async () => {
    const deps = {
      source: { ok: true as const, connections: [], bank: {} as never, toFailure: () => ({ kind: "unavailable" as const, message: "" }), reader: {} as never, writer: fakeWriter() },
      log: fakeLogger(),
      reader: null,
      writer: fakeWriter(),
      clock: { now: () => new Date() },
    };

    const res = await handleSetCounterpartyCategory(deps, { document: "12345", category: "01000000" });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /11-digit CPF or 14-digit CNPJ/i);
  });

  it("calls writer.setCounterpartyCategory and returns clean doc and affected count", async () => {
    let calledWith: unknown = null;
    const writer = fakeWriter({
      setCounterpartyCategory: (doc, cat) => {
        calledWith = { doc, cat };
        return { affected: 12 };
      },
    });

    const deps = {
      source: { ok: true as const, connections: [], bank: {} as never, toFailure: () => ({ kind: "unavailable" as const, message: "" }), reader: {} as never, writer },
      log: fakeLogger(),
      reader: null,
      writer,
      clock: { now: () => new Date() },
    };

    const res = await handleSetCounterpartyCategory(deps, { document: "12.345.678/0001-90", category: "02000000" });
    assert.equal(res.isError, undefined);
    assert.deepEqual(calledWith, { doc: "12345678000190", cat: "02000000" });
    assert.deepEqual(JSON.parse(textOf(res)), {
      document: "12345678000190",
      category: "02000000",
      affected: 12,
    });
  });
});

describe("corrections at any depth of the tree", () => {
  function depsWithWriter() {
    const calls: { readonly kind: string; readonly category: string }[] = [];
    const writer = fakeWriter({
      setCategory: (_ids, category) => {
        calls.push({ kind: "row", category });
        return { updated: 1, unknownIds: [] };
      },
      setCounterpartyCategory: (_document, category) => {
        calls.push({ kind: "counterparty", category });
        return { affected: 1 };
      },
    });
    const deps = {
      source: { ok: true as const, connections: [], bank: {} as never, toFailure: () => ({ kind: "unavailable" as const, message: "" }), reader: {} as never, writer },
      log: fakeLogger(),
      reader: null,
      writer,
      clock: { now: () => new Date() },
    };
    return { deps, calls };
  }

  it("accepts a subcategory for a row and for a counterparty", async () => {
    const { deps, calls } = depsWithWriter();

    const row = await handleSetCategory(deps, { transactionIds: ["t1"], category: "19010000" });
    const counterparty = await handleSetCounterpartyCategory(deps, { document: "12345678000190", category: "19010000" });

    assert.equal(row.isError, undefined);
    assert.equal(counterparty.isError, undefined);
    assert.equal(JSON.parse(textOf(counterparty)).category, "19010000");
    assert.deepEqual(calls, [{ kind: "row", category: "19010000" }, { kind: "counterparty", category: "19010000" }]);
  });

  for (const category of ["constructor", "toString", "1901"]) {
    it(`refuses ${JSON.stringify(category)}, which is not a tree id`, async () => {
      const { deps, calls } = depsWithWriter();

      const row = await handleSetCategory(deps, { transactionIds: ["t1"], category });
      const counterparty = await handleSetCounterpartyCategory(deps, { document: "12345678000190", category });

      assert.equal(row.isError, true);
      assert.equal(counterparty.isError, true);
      assert.deepEqual(calls, []);
    });
  }
});
