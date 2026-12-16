import type { ConsentState } from "../core/consent.ts";
import type { Clock, Connection, Consent } from "../core/contracts.ts";
import type { ConnectionDiagnosis } from "../core/diagnose.ts";
import type { Staleness } from "../core/staleness.ts";
import { describeSync } from "./sync.ts";

/** The `connections` section of `doctor`: one entry per configured id. */
export function formatConnection(diagnosis: ConnectionDiagnosis, clock: Clock): readonly string[] {
  if (diagnosis.connection === null) {
    return [`  ✗ ${diagnosis.id} — ${diagnosis.failure?.message ?? "unknown failure"}`];
  }

  if (diagnosis.state === "revoked") {
    return [`  ✗ ${diagnosis.id} — ${revokedReason(diagnosis.consent, diagnosis.id)}`];
  }

  if (diagnosis.state === "expired") {
    return [`  ✗ ${diagnosis.id} — ${expiredReason(diagnosis.consent, diagnosis.id)}`];
  }

  return formatUsableConnection(diagnosis, diagnosis.connection, clock);
}

function revokedReason(consent: Consent | null, id: string): string {
  if (consent?.revokedAt === undefined || consent.revokedAt === null) {
    return `${id} has an unreadable consent`;
  }
  return `consent revoked on ${dateOnly(consent.revokedAt)}; re-link this connection to restore access.`;
}

function expiredReason(consent: Consent | null, id: string): string {
  if (consent?.expiresAt === undefined || consent.expiresAt === null) {
    return `${id} has an unreadable consent`;
  }
  return `consent expired on ${dateOnly(consent.expiresAt)}.`;
}

function connectionMarker(connection: Connection, stale: boolean): string {
  if (connection.warnings.length > 0 || stale) {
    return "!";
  }
  return "✓";
}

function formatUsableConnection(diagnosis: ConnectionDiagnosis, connection: Connection, clock: Clock): readonly string[] {
  const { id, state, consent } = diagnosis;
  const sync = describeSync(connection.lastUpdatedAt, clock.now());
  const stale = staleLines(diagnosis.staleness);

  return [
    `  ${connectionMarker(connection, stale.length > 0)} ${id}  ${connection.institution}  ${connection.status}  ${sync}`,
    `           ${consentLine(state, consent)}`,
    ...stale,
    ...connection.warnings.map((warning) => `    ${warning}`),
  ];
}

function staleLines(staleness: Staleness | null): readonly string[] {
  // Stryker disable next-line ConditionalExpression: only a connection that was read reaches here, and its staleness is never null.
  if (staleness === null || staleness.reason === null) {
    return [];
  }
  return [`           stale: ${staleness.reason}`];
}

function consentLine(state: ConsentState, consent: Consent | null): string {
  if (consent === null) {
    return `consent: ${state}`;
  }
  return `consent: ${state}, ${consent.products.length} products`;
}

function dateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}
