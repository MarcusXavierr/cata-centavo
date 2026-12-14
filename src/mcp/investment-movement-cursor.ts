import { createHash } from "node:crypto";

import { z } from "zod";

/** Where the last listed movement sits: date, then position id, then movement id. */
export type MovementCursorPosition = {
  readonly date: string;
  readonly positionId: string;
  readonly id: string;
};

/** The filter a cursor belongs to. `null` means the input was not given. */
export type MovementCursorFilter = {
  readonly connectionId: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly type: string | null;
};

export type DecodedMovementCursor =
  | { readonly ok: true; readonly position: MovementCursorPosition }
  | { readonly ok: false; readonly message: string };

const PAYLOAD = z.object({ d: z.string(), p: z.string(), i: z.string(), f: z.string() });

type MovementCursorPayload = z.infer<typeof PAYLOAD>;

/** An opaque keyset cursor, bound to its filter by a fingerprint so it cannot be replayed against another. */
export function encodeCursor(position: MovementCursorPosition, filter: MovementCursorFilter): string {
  const payload: MovementCursorPayload = { d: position.date, p: position.positionId, i: position.id, f: fingerprint(filter) };
  // Stryker disable next-line StringLiteral: Buffer.from defaults to utf8
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string, filter: MovementCursorFilter): DecodedMovementCursor {
  const payload = parseCursor(cursor);
  if (payload === null) {
    return { ok: false, message: "cursor is not valid base64url JSON" };
  }
  if (payload.f !== fingerprint(filter)) {
    return { ok: false, message: "cursor does not match this filter" };
  }
  return { ok: true, position: { date: payload.d, positionId: payload.p, id: payload.i } };
}

function parseCursor(cursor: string): MovementCursorPayload | null {
  try {
    const parsed = PAYLOAD.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    if (!parsed.success) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function fingerprint(filter: MovementCursorFilter): string {
  const canonical = { connectionId: filter.connectionId, from: filter.from, to: filter.to, type: filter.type };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
