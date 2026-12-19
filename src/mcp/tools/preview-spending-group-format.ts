import type { Account } from "../../core/account.ts";
import { GROUP_BY, type KeyedGroup, type TransactionGroup } from "../../core/aggregate.ts";
import type { PreviewMonth } from "../../core/calendar.ts";
import type { MatchDiagnostics, NearMissBlock, TopCounterparty } from "../../core/match-preview.ts";
import type { DerivedTransaction } from "../../core/transaction.ts";
import { toDecimal } from "../format.ts";
import type { CardsBy } from "./spending-period.ts";
import { formatGroup } from "./transactions-format.ts";

/** One month of the preview: the group `summarizeTransactions` would report for it, if any. */
export type PreviewMonthTotal = PreviewMonth & { readonly group: TransactionGroup | undefined };

export type PreviewPayloadOptions = {
  readonly months: readonly PreviewMonthTotal[];
  readonly diagnostics: MatchDiagnostics;
  readonly cardsBy: CardsBy;
  readonly currency: string;
  readonly accounts: readonly Account[];
  readonly dataThrough: ReadonlyMap<string, string>;
};

/** The `previewSpendingGroup` payload: money as decimal strings, months shaped exactly like a month-grouped summary. */
export function formatPreview(options: PreviewPayloadOptions): unknown {
  const { months, diagnostics, accounts } = options;
  const first = months[0];
  const last = months.at(-1);
  return {
    window: { from: first?.startDate, to: last?.endDate },
    cardsBy: options.cardsBy,
    currency: options.currency,
    months: months.map((month) => formatMonth(month, accounts)),
    rules: diagnostics.rules.map(({ rule, count, spentCents }) => ({ rule, count, spent: toDecimal(spentCents) })),
    excludes: diagnostics.excludes.map(({ exclude, removed, spentCents }) => ({ exclude, removed, spent: toDecimal(spentCents) })),
    topCounterparties: diagnostics.topCounterparties.map(formatCounterparty),
    nearMisses: {
      excluded: formatBlock(diagnostics.nearMisses.excluded, ({ row, excludedBy }) => ({ ...formatRow(row), excludedBy })),
      partial: formatBlock(diagnostics.nearMisses.partial, ({ row, partialOf }) => ({ ...formatRow(row), partialOf })),
    },
    accountsCovered: accounts.length,
    dataThrough: [...options.dataThrough].map(([connectionId, through]) => ({ connectionId, through })),
  };
}

function formatMonth(month: PreviewMonthTotal, accounts: readonly Account[]): unknown {
  const group = month.group ?? emptyMonth(month.month);
  const formatted = formatGroup(group, GROUP_BY.month, { accounts, namedCards: [] }) as Readonly<Record<string, unknown>>;
  if (!month.partial) {
    return formatted;
  }
  return { ...formatted, partial: true };
}

/**
 * A month the match caught nothing in. Typed against `KeyedGroup`, so a money
 * field added to the groups must be added here too.
 */
function emptyMonth(month: string): KeyedGroup {
  return { kind: "keyed", key: month, name: null, spentCents: 0, receivedCents: 0, savedDepositedCents: 0, savedWithdrawnCents: 0, totalCents: 0, count: 0, sampleIds: [] };
}

function formatCounterparty(entry: TopCounterparty): unknown {
  return { key: entry.key, kind: entry.kind, name: entry.name, count: entry.count, spent: toDecimal(entry.spentCents) };
}

function formatBlock<Row>(block: NearMissBlock<Row>, shape: (row: Row) => unknown): unknown {
  return { count: block.count, spent: toDecimal(block.spentCents), rows: block.rows.map(shape) };
}

function formatRow(row: DerivedTransaction): Readonly<Record<string, unknown>> {
  return { id: row.id, date: row.localDate, descriptionNorm: row.descriptionNorm, amount: toDecimal(row.amountCents), accountId: row.accountId };
}
