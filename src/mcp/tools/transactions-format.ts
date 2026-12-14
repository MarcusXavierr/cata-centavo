import type { Aggregate, GroupBy, KeyedGroup, TransactionGroup } from "../../core/aggregate.ts";
import type { Account } from "../../core/account.ts";
import { categoryById } from "../../core/category.ts";
import { toDecimal } from "../format.ts";

/** The field each axis names its key with, so a group reads as what it is. */
export const KEY_FIELDS: Readonly<Record<GroupBy, string>> = {
  category: "category",
  month: "month",
  merchant: "merchant",
  counterparty: "counterparty",
  account: "accountId",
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
};

export type FormatResponseOptions = {
  readonly result: Aggregate;
  readonly groupBy: GroupBy;
  readonly range: { readonly startDate: string; readonly endDate: string };
  readonly currency: string;
  readonly accounts: readonly Account[];
  readonly dataThrough: ReadonlyMap<string, string>;
};

/** The `summarizeTransactions` payload: money as decimal strings, every group labelled for a human. */
export function formatResponse(options: FormatResponseOptions): unknown {
  const { result, groupBy, range, currency, accounts } = options;
  return {
    from: range.startDate,
    to: range.endDate,
    currency,
    groupBy,
    spent: toDecimal(result.spentCents),
    received: toDecimal(result.receivedCents),
    groups: result.groups.map((group) => formatGroup(group, groupBy, accounts)),
    ...upcomingField(result.upcoming),
    accountsCovered: accounts.length,
    dataThrough: [...options.dataThrough].map(([connectionId, through]) => ({ connectionId, through })),
  };
}

function upcomingField(upcoming: Aggregate["upcoming"]): Readonly<Record<string, unknown>> {
  if (upcoming.count === 0) {
    return {};
  }
  return { upcoming: { total: toDecimal(upcoming.totalCents), count: upcoming.count } };
}

function formatGroup(group: TransactionGroup, groupBy: GroupBy, accounts: readonly Account[]): unknown {
  const money = {
    spent: toDecimal(group.spentCents),
    received: toDecimal(group.receivedCents),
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
