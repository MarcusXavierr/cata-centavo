import type { Account } from "./account.ts";

/**
 * Cards the user named (ADR-0023). Pluggy cannot tell an additional physical
 * card from a virtual one, nor whose a card is, so the user says it once: a
 * name, a type, and the account + last four pairs the name covers. A reissued
 * card joins the same name, so its history stays under one card.
 */

/** The types a named card can have. Portuguese, because they are labels the user reads, like "Outros". */
export const CARD_TYPES = { own: "titular", additional: "adicional", virtual: "virtual" } as const;

export type CardType = (typeof CARD_TYPES)[keyof typeof CARD_TYPES];

const CARD_TYPE_VALUES: ReadonlySet<string> = new Set(Object.values(CARD_TYPES));

/** Whether a stored string is one of the card types. */
export function isCardType(value: string): value is CardType {
  return CARD_TYPE_VALUES.has(value);
}

/** One card number under a name: the account it belongs to and its last four digits. */
export type CardMember = { readonly accountId: string; readonly lastFour: string };

export type NamedCard = {
  readonly id: string;
  readonly name: string;
  readonly type: CardType;
  readonly members: readonly CardMember[];
  readonly createdAt: string;
  readonly updatedAt: string;
};

/** What a row carries of the named card it was paid with. */
export type NamedCardRef = Pick<NamedCard, "id" | "name" | "type">;

type CardRow = { readonly accountId: string; readonly cardLastFour: string | null; readonly namedCard?: NamedCardRef };

/**
 * Stamps `namedCard` on every row whose account and last four are a member of
 * a named card. Rows of no named card come back untouched, without the key.
 */
export function markNamedCards<Row extends CardRow>(rows: readonly Row[], cards: readonly NamedCard[]): readonly (Row & { readonly namedCard?: NamedCardRef })[] {
  if (cards.length === 0) {
    return rows;
  }
  const owners = new Map<string, NamedCardRef>();
  for (const card of cards) {
    for (const member of card.members) {
      owners.set(memberKey(member.accountId, member.lastFour), { id: card.id, name: card.name, type: card.type });
    }
  }
  return rows.map((row) => {
    const owner = owners.get(memberKey(row.accountId, row.cardLastFour));
    if (owner === undefined) {
      return row;
    }
    return { ...row, namedCard: owner };
  });
}

function memberKey(accountId: string, lastFour: string | null): string {
  return `${accountId}\u0000${lastFour ?? ""}`;
}

/** Where a row lands on the card axis: its named card, or else its account and card number (`null` for no number). */
export type CardBucket =
  | { readonly kind: "named"; readonly cardId: string }
  | { readonly kind: "card"; readonly accountId: string; readonly lastFour: string | null };

/**
 * The card axis's group key (ADR-0023): the named card when the row is
 * stamped with one, else account + last four, so the same number on two
 * accounts never merges. Opaque to everything but `cardBucket`, its decoder.
 */
export function cardBucketKey(row: CardRow): string {
  if (row.namedCard !== undefined) {
    return JSON.stringify(["named", row.namedCard.id]);
  }
  return JSON.stringify(["card", row.accountId, row.cardLastFour]);
}

/** Reads back a key `cardBucketKey` wrote; any other string is a bug, so it throws. */
export function cardBucket(key: string): CardBucket {
  const parts = partsOf(key);
  const bucket = namedBucket(parts) ?? numberBucket(parts);
  if (bucket === null) {
    throw new Error(`${key} is not a card bucket key`);
  }
  return bucket;
}

function namedBucket(parts: readonly unknown[]): CardBucket | null {
  const [kind, cardId] = parts;
  if (parts.length === 2 && kind === "named" && typeof cardId === "string") {
    return { kind: "named", cardId };
  }
  return null;
}

function numberBucket(parts: readonly unknown[]): CardBucket | null {
  const [kind, accountId, lastFour] = parts;
  if (parts.length === 3 && kind === "card" && typeof accountId === "string" && isLastFour(lastFour)) {
    return { kind: "card", accountId, lastFour };
  }
  return null;
}

function partsOf(key: string): readonly unknown[] {
  const parts: unknown = JSON.parse(key);
  if (Array.isArray(parts)) {
    return parts as unknown[];
  }
  return [];
}

function isLastFour(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** Whether `lastFour` is the account owner's own card on `account`: the last four of the account's number (ADR-0023). */
export function isOwnCard(account: Account | undefined, lastFour: string | null): boolean {
  const ownLastFour = account?.credit?.ownCardLastFour ?? null;
  return lastFour !== null && ownLastFour === lastFour;
}

type StoredRule = Record<string, unknown>;
type StoredMatch = { readonly any?: StoredRule[]; readonly exclude?: StoredRule[] };

function rulesOf(match: StoredMatch): readonly StoredRule[] {
  return [...(match.any ?? []), ...(match.exclude ?? [])];
}

/**
 * A stored match with every `card` condition naming `fromKey` renamed to
 * `toKey`, or `null` when no rule names it. Stored matches are normalized,
 * so the keys compare exactly; the read path revalidates whatever this writes.
 */
export function renameCardInMatchJson(json: string, fromKey: string, toKey: string): string | null {
  const match = JSON.parse(json) as StoredMatch;
  const rules = rulesOf(match).filter((rule) => rule["card"] === fromKey);
  if (rules.length === 0) {
    return null;
  }
  for (const rule of rules) {
    rule["card"] = toKey;
  }
  return JSON.stringify(match);
}

/** Whether a stored match names the card, by its folded name or by its id. */
export function matchNamesCard(json: string, card: { readonly nameKey: string; readonly id: string }): boolean {
  return rulesOf(JSON.parse(json) as StoredMatch).some((rule) => rule["card"] === card.nameKey || rule["cardId"] === card.id);
}
