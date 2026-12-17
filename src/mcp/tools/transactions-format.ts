import { GROUP_BY, type Aggregate, type GroupBy, type KeyedGroup, type Saved, type TransactionGroup } from "../../core/aggregate.ts";
import type { Account } from "../../core/account.ts";
import type { CardWindow } from "../../core/bill-attribution.ts";
import { categoryById } from "../../core/category.ts";
import { daysBetween } from "../../core/date.ts";
import type { SubcategoryGap } from "../../core/subcategory-coverage.ts";
import { toDecimal } from "../format.ts";
import { spentGapsField, subcategoryLabel } from "./category-format.ts";
import type { SpendingPeriod } from "./spending-period.ts";

/** The field each axis names its key with, so a group reads as what it is. */
export const KEY_FIELDS: Readonly<Record<GroupBy, string>> = {
  category: "category",
  month: "month",
  merchant: "merchant",
  counterparty: "counterparty",
  account: "accountId",
  subcategory: "subcategory",
};

/** Labels read only a group's identity, so a comparison row can be named by the same table. */
type GroupIdentity = Pick<KeyedGroup, "key" | "name">;

type LabelOf = (group: GroupIdentity, accounts: readonly Account[]) => string;

const LABELS: Readonly<Record<GroupBy, LabelOf>> = {
  category: categoryLabel,
  month: keyLabel,
  merchant: keyLabel,
  counterparty: counterpartyLabel,
  account: accountLabel,
  subcategory: subcategoryLabel,
};

export type FormatResponseOptions = {
  readonly result: Aggregate;
  readonly groupBy: GroupBy;
  readonly range: { readonly startDate: string; readonly endDate: string };
  readonly currency: string;
  readonly accounts: readonly Account[];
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
  return {
    from: range.startDate,
    to: range.endDate,
    currency,
    groupBy,
    ...formatCards(options.period, accounts),
    spent: toDecimal(result.spentCents),
    received: toDecimal(result.receivedCents),
    ...savedField(result.saved),
    groups: result.groups.map((group) => formatGroup(group, groupBy, accounts)),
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
  return { accountId: card.accountId, label: labelOf(GROUP_BY.account, { key: card.accountId, name: null }, accounts), ...billWindow, ...open };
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

export function formatGroup(group: TransactionGroup, groupBy: GroupBy, accounts: readonly Account[]): unknown {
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
  return { [KEY_FIELDS[groupBy]]: group.key, label: labelOf(groupBy, group, accounts), ...money };
}

/** The human label for one group on one axis, the same in every tool that shows groups. */
export function labelOf(groupBy: GroupBy, group: GroupIdentity, accounts: readonly Account[]): string {
  return LABELS[groupBy](group, accounts);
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

function accountLabel(group: GroupIdentity, accounts: readonly Account[]): string {
  const account = accounts.find((candidate) => candidate.id === group.key);
  if (account === undefined) {
    throw new Error(`account ${String(group.key)} was not among the loaded accounts`);
  }
  return `${account.institution} · ${account.name}`;
}
