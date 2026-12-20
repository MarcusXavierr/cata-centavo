import { type Aggregate, type GroupBy, type KeyedGroup, type Saved, type TransactionGroup } from "../../core/aggregate.ts";
import type { Account } from "../../core/account.ts";
import type { CardWindow } from "../../core/bill-attribution.ts";
import { cardBucket, isOwnCard, type NamedCard } from "../../core/cards.ts";
import { categoryById } from "../../core/category.ts";
import { daysBetween } from "../../core/date.ts";
import type { SubcategoryGap } from "../../core/subcategory-coverage.ts";
import { toDecimal } from "../format.ts";
import { spentGapsField, subcategoryLabel } from "./category-format.ts";
import type { SpendingPeriod } from "./spending-period.ts";

/** Labels and key fields read only a group's identity, so a comparison row can be named by the same tables. */
type GroupIdentity = Pick<KeyedGroup, "key" | "name">;

/** What labels and key fields may need beyond the group: the loaded accounts and the user's named cards. */
export type LabelContext = { readonly accounts: readonly Account[]; readonly namedCards: readonly NamedCard[] };

type KeyFields = (group: GroupIdentity, context: LabelContext) => Readonly<Record<string, unknown>>;

/** A key field named after the axis, so a group reads as what it is. */
function field(name: string): KeyFields {
  return (group) => ({ [name]: group.key });
}

/** The fields each axis writes a group's key as. A card bucket needs several (ADR-0023). */
const KEY_FIELDS: Readonly<Record<GroupBy, KeyFields>> = {
  category: field("category"),
  month: field("month"),
  merchant: field("merchant"),
  counterparty: field("counterparty"),
  account: field("accountId"),
  subcategory: field("subcategory"),
  card: cardKeyFields,
};

/** A group's key as the fields its axis writes, the same in every tool that shows groups. */
export function keyFieldsOf(groupBy: GroupBy, group: GroupIdentity, context: LabelContext): Readonly<Record<string, unknown>> {
  return KEY_FIELDS[groupBy](group, context);
}

type LabelOf = (group: GroupIdentity, context: LabelContext) => string;

const LABELS: Readonly<Record<GroupBy, LabelOf>> = {
  category: categoryLabel,
  month: keyLabel,
  merchant: keyLabel,
  counterparty: counterpartyLabel,
  account: (group, context) => accountLabel(group.key, context.accounts),
  subcategory: subcategoryLabel,
  card: cardLabel,
};

export type FormatResponseOptions = {
  readonly result: Aggregate;
  readonly groupBy: GroupBy;
  readonly range: { readonly startDate: string; readonly endDate: string };
  readonly currency: string;
  readonly accounts: readonly Account[];
  /** The user's named cards, which the card axis labels its groups with. */
  readonly namedCards: readonly NamedCard[];
  readonly dataThrough: ReadonlyMap<string, string>;
  readonly period: CardCounting;
  /** The lower-bound report; `null` when the request did not filter or group by a subcategory. */
  readonly gaps: readonly SubcategoryGap[] | null;
};

/** How a range counted its card rows. */
export type CardCounting = Pick<SpendingPeriod, "cardsBy" | "cardsByNote" | "cards">;

/** The `summarizeTransactions` payload: money as decimal strings, every group labelled for a human. */
export function formatResponse(options: FormatResponseOptions): unknown {
  const { result, groupBy, range, currency, accounts } = options;
  const context = { accounts, namedCards: options.namedCards };
  return {
    from: range.startDate,
    to: range.endDate,
    currency,
    groupBy,
    ...formatCards(options.period, accounts),
    spent: toDecimal(result.spentCents),
    received: toDecimal(result.receivedCents),
    ...savedField(result.saved),
    groups: result.groups.map((group) => formatGroup(group, groupBy, context)),
    withoutSubcategory: spentGapsField(options.gaps),
    ...upcomingField(result.upcoming),
    accountsCovered: accounts.length,
    dataThrough: [...options.dataThrough].map(([connectionId, through]) => ({ connectionId, through })),
  };
}

/** `cardsBy`, the note when bill mode was not applied, and each card's bill window: shared by every tool that totals spending. */
export function formatCards(period: CardCounting, accounts: readonly Account[]): Readonly<Record<string, unknown>> {
  let cards: Readonly<Record<string, unknown>> = {};
  if (period.cards.length > 0) {
    cards = { cards: period.cards.map((card) => formatCard(card, accounts)) };
  }
  return { cardsBy: period.cardsBy, cardsByNote: period.cardsByNote, ...cards };
}

function formatCard(card: CardWindow, accounts: readonly Account[]): unknown {
  let billWindow: Readonly<Record<string, unknown>> = {};
  if (card.from !== null && card.to !== null) {
    billWindow = { billWindow: { from: card.from, to: card.to, days: daysBetween(card.from, card.to) + 1 } };
  }
  let open: Readonly<Record<string, unknown>> = {};
  if (card.partial) {
    open = { partial: true, closesOn: card.closesOn };
  }
  return { accountId: card.accountId, label: accountLabel(card.accountId, accounts), ...billWindow, ...open };
}

function upcomingField(upcoming: Aggregate["upcoming"]): Readonly<Record<string, unknown>> {
  if (upcoming.count === 0) {
    return {};
  }
  return { upcoming: { total: toDecimal(upcoming.totalCents), count: upcoming.count } };
}

/**
 * Money set aside, or nothing at all when none was: `deposited` and `withdrawn`
 * as magnitudes, `net` as deposited minus withdrawn. Shared by every tool that
 * reports spending, so the shape and the omission rule are one.
 */
export function savedField(saved: Saved): Readonly<Record<string, unknown>> {
  if (saved.depositedCents === 0 && saved.withdrawnCents === 0) {
    return {};
  }
  return {
    saved: {
      deposited: toDecimal(saved.depositedCents),
      withdrawn: toDecimal(saved.withdrawnCents),
      net: toDecimal(saved.depositedCents - saved.withdrawnCents),
    },
  };
}

export function formatGroup(group: TransactionGroup, groupBy: GroupBy, context: LabelContext): unknown {
  const money = {
    spent: toDecimal(group.spentCents),
    received: toDecimal(group.receivedCents),
    ...savedField({ depositedCents: group.savedDepositedCents, withdrawnCents: group.savedWithdrawnCents }),
    total: toDecimal(group.totalCents),
    count: group.count,
    sampleIds: group.sampleIds,
  };
  if (group.kind === "others") {
    return { others: true, label: "Outros", groupCount: group.groupCount, ...money };
  }
  return { ...keyFieldsOf(groupBy, group, context), label: labelOf(groupBy, group, context), ...money };
}

/** The human label for one group on one axis, the same in every tool that shows groups. */
export function labelOf(groupBy: GroupBy, group: GroupIdentity, context: LabelContext): string {
  return LABELS[groupBy](group, context);
}

function categoryLabel(group: GroupIdentity): string {
  if (group.key === null) {
    return "Uncategorized";
  }
  const category = categoryById(group.key);
  if (category === undefined) {
    throw new Error(`category ${group.key} is not in the display taxonomy`);
  }
  return category.pt;
}

/** Month and merchant keys are already readable: `2026-01`, `IFOOD`. */
function keyLabel(group: GroupIdentity): string {
  return group.key ?? "";
}

function counterpartyLabel(group: GroupIdentity): string {
  return group.name ?? group.key ?? "Sem contraparte";
}

function accountLabel(accountId: string | null, accounts: readonly Account[]): string {
  const account = accountOf(accountId, accounts);
  return `${account.institution} · ${account.name}`;
}

function accountOf(accountId: string | null, accounts: readonly Account[]): Account {
  const account = accounts.find((candidate) => candidate.id === accountId);
  if (account === undefined) {
    throw new Error(`account ${String(accountId)} was not among the loaded accounts`);
  }
  return account;
}

/** A card bucket's key: the name and type of a named card, else the account, the last four and the own-card mark. */
function cardKeyFields(group: GroupIdentity, context: LabelContext): Readonly<Record<string, unknown>> {
  const bucket = cardBucket(String(group.key));
  if (bucket.kind === "named") {
    const card = namedCardOf(bucket.cardId, context.namedCards);
    return { card: card.name, cardType: card.type };
  }
  let ownCard: true | undefined;
  if (isOwnCard(accountOf(bucket.accountId, context.accounts), bucket.lastFour)) {
    ownCard = true;
  }
  return { accountId: bucket.accountId, lastFour: bucket.lastFour, ownCard };
}

/** `"Cartão da Ana · adicional"`, `"Itaú · Visa · final 1234"` (`· titular` on the account owner's card), or `"Itaú · Visa · sem cartão"`. */
function cardLabel(group: GroupIdentity, context: LabelContext): string {
  const bucket = cardBucket(String(group.key));
  if (bucket.kind === "named") {
    const card = namedCardOf(bucket.cardId, context.namedCards);
    return `${card.name} · ${card.type}`;
  }
  const account = accountLabel(bucket.accountId, context.accounts);
  if (bucket.lastFour === null) {
    return `${account} · sem cartão`;
  }
  if (isOwnCard(accountOf(bucket.accountId, context.accounts), bucket.lastFour)) {
    return `${account} · final ${bucket.lastFour} · titular`;
  }
  return `${account} · final ${bucket.lastFour}`;
}

/** The read stamped rows from these same cards, so a named bucket's card is always here. */
function namedCardOf(cardId: string, namedCards: readonly NamedCard[]): NamedCard {
  const card = namedCards.find((candidate) => candidate.id === cardId);
  if (card === undefined) {
    throw new Error(`named card ${cardId} was not among the loaded cards`);
  }
  return card;
}
