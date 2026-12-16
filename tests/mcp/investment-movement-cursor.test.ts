import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  decodeCursor,
  encodeCursor,
  type MovementCursorFilter,
  type MovementCursorPosition,
} from "../../src/mcp/investment-movement-cursor.ts";

const POSITION: MovementCursorPosition = { date: "2026-09-15", positionId: "position-1", id: "movement-1" };
const FILTER: MovementCursorFilter = { connectionId: "conn-1", from: "2026-01-01", to: "2026-12-31", type: "sell" };
const OPEN_FILTER: MovementCursorFilter = { connectionId: null, from: null, to: null, type: null };
const INVALID = { ok: false, message: "cursor is not valid base64url JSON" } as const;
const MISMATCH = { ok: false, message: "cursor does not match this filter" } as const;

function encoded(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

describe("investment movement cursor", () => {
  for (const filter of [FILTER, OPEN_FILTER]) {
    it(`round-trips the position under ${JSON.stringify(filter)}`, () => {
      assert.deepEqual(decodeCursor(encodeCursor(POSITION, filter), filter), { ok: true, position: POSITION });
    });
  }

  const changed: readonly [string, MovementCursorFilter][] = [
    ["connectionId", { ...FILTER, connectionId: "conn-2" }],
    ["connectionId to null", { ...FILTER, connectionId: null }],
    ["from", { ...FILTER, from: "2026-01-02" }],
    ["from to null", { ...FILTER, from: null }],
    ["to", { ...FILTER, to: "2026-12-30" }],
    ["to to null", { ...FILTER, to: null }],
    ["type", { ...FILTER, type: "buy" }],
    ["type to null", { ...FILTER, type: null }],
  ];

  for (const [field, other] of changed) {
    it(`rejects a cursor when ${field} differs`, () => {
      assert.deepEqual(decodeCursor(encodeCursor(POSITION, FILTER), other), MISMATCH);
    });
  }

  it("rejects a cursor when from and to swap", () => {
    const swapped = { ...FILTER, from: FILTER.to, to: FILTER.from };

    assert.deepEqual(decodeCursor(encodeCursor(POSITION, FILTER), swapped), MISMATCH);
  });

  it("rejects malformed base64url without throwing", () => {
    assert.deepEqual(decodeCursor("!!!", FILTER), INVALID);
  });

  it("rejects base64url that does not contain JSON", () => {
    assert.deepEqual(decodeCursor(Buffer.from("not-json", "utf8").toString("base64url"), FILTER), INVALID);
  });

  const malformed: readonly [string, unknown][] = [
    ["an array", ["2026-09-15", "position-1", "movement-1", "x"]],
    ["null", null],
    ["a string", "cursor"],
    ["a missing date", { p: "position-1", i: "movement-1", f: "x" }],
    ["a numeric date", { d: 20260915, p: "position-1", i: "movement-1", f: "x" }],
    ["a missing position", { d: "2026-09-15", i: "movement-1", f: "x" }],
    ["a numeric position", { d: "2026-09-15", p: 1, i: "movement-1", f: "x" }],
    ["a missing id", { d: "2026-09-15", p: "position-1", f: "x" }],
    ["a numeric id", { d: "2026-09-15", p: "position-1", i: 1, f: "x" }],
    ["a missing fingerprint", { d: "2026-09-15", p: "position-1", i: "movement-1" }],
    ["a numeric fingerprint", { d: "2026-09-15", p: "position-1", i: "movement-1", f: 1 }],
  ];

  for (const [name, payload] of malformed) {
    it(`rejects ${name}`, () => {
      assert.deepEqual(decodeCursor(encoded(payload), FILTER), INVALID);
    });
  }
});
