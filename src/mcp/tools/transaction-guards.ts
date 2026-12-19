/** Refusals the transaction tools share, worded once so they read the same from any of them. */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Account } from "../../core/account.ts";
import type { NamedCardStore } from "../../core/contracts.ts";
import { nameKey } from "../../core/name-key.ts";
import type { RawMatchRule, RawTransactionMatch } from "../../core/transaction-match.ts";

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

/**
 * Refuses a `match` naming an account that is not connected, or a card the
 * user never saved (or deleted), with the path of the first one. The boundary
 * cannot check this, because the accounts are only known once loaded; it runs
 * right after loading and before any query.
 */
export function matchRefusal(match: RawTransactionMatch | undefined, accounts: readonly Account[], cards: KnownCards): string | null {
  const problem = unknownMatchAccount(match, accounts) ?? unknownMatchCard(match, cards);
  if (problem === null) {
    return null;
  }
  return `Invalid transaction filters: ${problem}.`;
}

/** The first `accountId` condition naming an account that is not connected, as `match.<path>.accountId is not …`; `null` when none does. */
export function unknownMatchAccount(match: RawTransactionMatch | undefined, accounts: readonly Account[]): string | null {
  const known = new Set(accounts.map((account) => account.id));
  const unknown = conditionsOf(match, "accountId").find(({ value }) => !known.has(value));
  if (unknown === undefined) {
    return null;
  }
  return `match.${unknown.path}.accountId is not one of the connected accounts`;
}

/** The names (folded) and ids of the cards the user saved (ADR-0023). */
export type KnownCards = { readonly nameKeys: ReadonlySet<string>; readonly ids: ReadonlySet<string> };

/** What the card store holds, or nothing when it is unavailable, so a `card` condition is refused rather than silently empty. */
export function knownCardsOf(store: Pick<NamedCardStore, "list"> | null | undefined): KnownCards {
  const cards = store?.list() ?? [];
  return { nameKeys: new Set(cards.map((card) => nameKey(card.name))), ids: new Set(cards.map((card) => card.id)) };
}

/** The first `card` or `cardId` condition no saved card answers to, as `match.<path>.card is not a named card; …`; `null` when none. */
export function unknownMatchCard(match: RawTransactionMatch | undefined, cards: KnownCards): string | null {
  const byName = conditionsOf(match, "card").find(({ value }) => !cards.nameKeys.has(nameKey(value)));
  if (byName !== undefined) {
    return `match.${byName.path}.card is not a named card; listCards shows them`;
  }
  const byId = conditionsOf(match, "cardId").find(({ value }) => !cards.ids.has(value));
  if (byId !== undefined) {
    return `match.${byId.path}.cardId is not a named card; listCards shows them`;
  }
  return null;
}

type StringKind = "accountId" | "card" | "cardId";

function conditionsOf(match: RawTransactionMatch | undefined, kind: StringKind): readonly { readonly path: string; readonly value: string }[] {
  const parts: readonly (readonly [string, readonly RawMatchRule[]])[] = [["any", match?.any ?? []], ["exclude", match?.exclude ?? []]];
  return parts.flatMap(([part, rules]) => rules.flatMap((rule, index) => {
    const value = rule[kind];
    if (value === undefined) {
      return [];
    }
    return [{ path: `${part}.${String(index)}`, value }];
  }));
}

type Loaded = {
  readonly accounts: readonly Account[];
  readonly unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[];
};

/**
 * The checks every spending total runs once the accounts are loaded, in
 * order: an unavailable connection, mixed currencies, a `match` naming an
 * account that is not connected or a card that was never saved. On success,
 * the one currency.
 */
export function spendingGuards(
  log: ToolDeps["log"],
  startedAt: number,
  loaded: Loaded,
  check: { readonly match: RawTransactionMatch | undefined; readonly cards: KnownCards },
): { readonly ok: true; readonly currency: string } | { readonly ok: false; readonly result: CallToolResult } {
  const unavailable = unavailableRefusal(loaded.unavailable);
  if (unavailable !== null) {
    return { ok: false, result: finishToolError(log, startedAt, unavailable.message, unavailable.fields) };
  }
  const currency = oneCurrency(loaded.accounts);
  if (currency === null) {
    return { ok: false, result: currencyError(log, startedAt, loaded.accounts) };
  }
  const refusal = matchRefusal(check.match, loaded.accounts, check.cards);
  if (refusal !== null) {
    return { ok: false, result: finishToolError(log, startedAt, refusal, { outcome: "invalid-input" }) };
  }
  return { ok: true, currency };
}
