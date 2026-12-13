import type { LoadResult } from "../../core/transactions.ts";
import type { Source } from "../source.ts";

type ReadySource = Extract<Source, { readonly ok: true }>;

/**
 * An unknown `connectionId` narrows to nothing rather than to every connection:
 * loading the lot would answer a question the caller did not ask. The empty
 * load is what earns the readable notice from {@link unavailableNotice}.
 */
export function connectionsToLoad(source: ReadySource, connectionId: string | undefined): readonly string[] {
  if (connectionId === undefined) {
    return source.connections;
  }
  if (source.connections.includes(connectionId)) {
    return [connectionId];
  }
  return [];
}

/** Explains a partial answer: which connections failed, or that the named one does not exist. */
export function unavailableNotice(
  unavailable: LoadResult["unavailable"],
  connectionId: string | undefined,
  connectionIds: readonly string[],
): string | undefined {
  if (unavailable.length > 0) {
    return `Some connections were unavailable: ${unavailable.map((entry) => entry.connectionId).join(", ")}.`;
  }
  if (connectionId !== undefined && connectionIds.length === 0) {
    return `Connection ${connectionId} is unavailable or not configured.`;
  }
  return undefined;
}
