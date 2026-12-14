/** Refusals the transaction tools share, worded once so they read the same from any of them. */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Account } from "../../core/account.ts";

import { finishToolError, type ToolDeps } from "./result.ts";

/** The one currency every account shares, or null when they mix; money in two currencies never adds up. */
export function oneCurrency(accounts: readonly Account[]): string | null {
  const currencies = currenciesIn(accounts);
  if (currencies.length !== 1) {
    return null;
  }
  const currency = currencies[0];
  if (currency === undefined) {
    return null;
  }
  return currency;
}

function currenciesIn(accounts: readonly Account[]): readonly string[] {
  return [...new Set(accounts.map((account) => account.currency))].sort();
}

export function currencyError(log: ToolDeps["log"], startedAt: number, accounts: readonly Account[]): CallToolResult {
  const currencies = currenciesIn(accounts);
  return finishToolError(log, startedAt, `Cannot consolidate transactions across currencies: ${currencies.join(", ")}.`, { currencies });
}

export function unavailableRefusal(
  unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[],
): { readonly message: string; readonly fields: Readonly<Record<string, unknown>> } | null {
  if (unavailable.length === 0) {
    return null;
  }
  return {
    message: `Cannot read transactions because ${unavailable
      .map(({ connectionId, kind, message }) => `${connectionId} (${kind}): ${message}`)
      .join("; ")}`,
    fields: { unavailable: unavailable.length },
  };
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
