import type { DatabaseSync } from "node:sqlite";

import type { Clock } from "../core/contracts.ts";

const OWNER_UPSERT = `
  INSERT INTO userdata.owner_documents (connection_id, document, harvested_at)
  VALUES (?, ?, ?)
  ON CONFLICT(connection_id) DO UPDATE SET
    document = excluded.document,
    harvested_at = excluded.harvested_at
`;

/**
 * Writes the owner's CPF for one connection into `data.db`, which is never
 * dropped: a cache rebuild while the identity endpoint is down must not lose
 * the rule (ADR-0008). The CPF is the only identity field stored anywhere.
 */
export function ownerWriter(db: DatabaseSync, clock: Clock): (connectionId: string, document: string) => void {
  const upsert = db.prepare(OWNER_UPSERT);
  return (connectionId, document) => {
    upsert.run(connectionId, document, clock.now().toISOString());
  };
}
