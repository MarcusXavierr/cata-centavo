import { GROUP_BY, groupName, groupRows, type GroupState } from "./aggregate.ts";
import type { FlaggedTransaction } from "./contracts.ts";
import { evaluateFlags, type ConditionSlot, type MatchVerdict } from "./transaction-match.ts";
import type { DerivedTransaction } from "./transaction.ts";

/** How many rows of each near-miss block reach the wire; `count` and `spentCents` cover them all. */
export const NEAR_MISS_ROWS = 20;

/** How many counterparties the preview lists. */
export const TOP_COUNTERPARTIES = 10;

export type RuleHits = { readonly rule: number; readonly count: number; readonly spentCents: number };

export type ExcludeHits = { readonly exclude: number; readonly removed: number; readonly spentCents: number };

export type NearMissBlock<Row> = { readonly count: number; readonly spentCents: number; readonly rows: readonly Row[] };

export type ExcludedRow = { readonly row: DerivedTransaction; readonly excludedBy: readonly number[] };

export type PartialRow = { readonly row: DerivedTransaction; readonly partialOf: MatchVerdict["partialOf"] };

export type TopCounterparty = {
  readonly key: string;
  readonly kind: "document" | "description";
  readonly name: string | null;
  readonly count: number;
  readonly spentCents: number;
};

/** What a match caught, rule by rule, and what it almost caught. */
export type MatchDiagnostics = {
  readonly rules: readonly RuleHits[];
  readonly excludes: readonly ExcludeHits[];
  readonly topCounterparties: readonly TopCounterparty[];
  readonly nearMisses: {
    readonly excluded: NearMissBlock<ExcludedRow>;
    readonly partial: NearMissBlock<PartialRow>;
  };
};

export type PreviewDiagnosticsOptions = {
  readonly flagged: readonly FlaggedTransaction[];
  readonly layout: readonly ConditionSlot[];
  readonly today: string;
};

type Judged = { readonly row: DerivedTransaction; readonly verdict: MatchVerdict };

/**
 * Rule hits, exclusions, top counterparties and near misses over rows whose
 * conditions SQL already flagged. Every money figure goes through `groupRows`,
 * so a row counts as spending here exactly when it does in the totals.
 */
export function previewDiagnostics(options: PreviewDiagnosticsOptions): MatchDiagnostics {
  const { layout, today } = options;
  const judged = options.flagged.map(({ row, flags }) => ({ row, verdict: evaluateFlags(layout, flags) }));
  const caught = judged.filter(({ verdict }) => verdict.caughtBy.length > 0);
  const matched = caught.filter(({ verdict }) => verdict.matched);
  const excluded = caught.filter(({ verdict }) => !verdict.matched);
  const partial = judged.filter(({ verdict }) => verdict.caughtBy.length === 0 && verdict.partialOf.length > 0);
  return {
    rules: ruleNumbers(layout, "any").map((rule) => ruleHits(rule, matched.filter(({ verdict }) => verdict.caughtBy.includes(rule)), today)),
    excludes: ruleNumbers(layout, "exclude").map((exclude) => excludeHits(exclude, excluded.filter(({ verdict }) => verdict.excludedBy.includes(exclude)), today)),
    topCounterparties: topCounterparties(matched.map(({ row }) => row), today),
    nearMisses: {
      excluded: block(excluded, today, ({ row, verdict }) => ({ row, excludedBy: verdict.excludedBy })),
      partial: block(partial, today, ({ row, verdict }) => ({ row, partialOf: verdict.partialOf })),
    },
  };
}

function ruleNumbers(layout: readonly ConditionSlot[], part: ConditionSlot["part"]): readonly number[] {
  return [...new Set(layout.filter((slot) => slot.part === part).map((slot) => slot.rule))];
}

function ruleHits(rule: number, rows: readonly Judged[], today: string): RuleHits {
  return { rule, count: rows.length, spentCents: spentOf(rows, today) };
}

function excludeHits(exclude: number, rows: readonly Judged[], today: string): ExcludeHits {
  return { exclude, removed: rows.length, spentCents: spentOf(rows, today) };
}

function spentOf(rows: readonly Judged[], today: string): number {
  return groupRows(rows.map(({ row }) => row), today).spentCents;
}

function block<Row>(rows: readonly Judged[], today: string, shape: (judged: Judged) => Row): NearMissBlock<Row> {
  const largest = [...rows].sort((left, right) => byMagnitude(left.row, right.row)).slice(0, NEAR_MISS_ROWS);
  return { count: rows.length, spentCents: spentOf(rows, today), rows: largest.map(shape) };
}

function byMagnitude(left: DerivedTransaction, right: DerivedTransaction): number {
  const difference = Math.abs(right.amountCents) - Math.abs(left.amountCents);
  if (difference !== 0) {
    return difference;
  }
  return left.id.localeCompare(right.id);
}

/**
 * Rows with a CPF/CNPJ group by it, the counterparty axis; the rest, card
 * purchases among them, group by their normalized description, the merchant
 * axis. The two lists merge into one ranking by spending.
 */
function topCounterparties(rows: readonly DerivedTransaction[], today: string): readonly TopCounterparty[] {
  const byDocument = groupRows(rows.filter((row) => row.document !== null), today, GROUP_BY.counterparty).states
    .map((state) => counterparty(state, "document", groupName(GROUP_BY.counterparty, state.rows)));
  const byDescription = groupRows(rows.filter((row) => row.document === null), today, GROUP_BY.merchant).states
    .map((state) => counterparty(state, "description", null));
  return [...byDocument, ...byDescription].sort(bySpending).slice(0, TOP_COUNTERPARTIES);
}

function counterparty(state: GroupState, kind: TopCounterparty["kind"], name: string | null): TopCounterparty {
  return { key: state.key ?? "", kind, name, count: state.rows.length, spentCents: state.spentCents };
}

function bySpending(left: TopCounterparty, right: TopCounterparty): number {
  const difference = right.spentCents - left.spentCents;
  if (difference !== 0) {
    return difference;
  }
  return left.key.localeCompare(right.key);
}
