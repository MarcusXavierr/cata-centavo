import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { ACCOUNT_TYPES, type Account } from "../../core/account.ts";
import { calendarParts, dayInMonth, previewMonths, type PreviewMonth } from "../../core/calendar.ts";
import type { Logger, SpendingGroupStore, StoredSpendingGroup } from "../../core/contracts.ts";
import { todayIn } from "../../core/date.ts";
import { connectionFreshness, coveredMonths, cutoffOf, dataFrom, freshConnections, type ConnectionFreshness } from "../../core/group-coverage.ts";
import { identifyPlans } from "../../core/instalment-identity.ts";
import type { PlanGroup } from "../../core/instalment-grouping.ts";
import { detectRecurringPayments, type RecurringPayment } from "../../core/recurring-payments.ts";
import { projectMonth, scheduledIds, scheduledUpcoming, variableRest, type Projection } from "../../core/spending-projection.ts";
import { bySeverity, byThisDay, largestRow, limitStatus, vsAverage } from "../../core/spending-groups.ts";
import { nameKey } from "../../core/name-key.ts";
import type { TransactionMatch } from "../../core/transaction-match.ts";
import type { DerivedTransaction } from "../../core/transaction.ts";
import type { LoadResult, TransactionReader } from "../../core/transactions.ts";
import type { Source } from "../source.ts";
import { finishToolError, textResult, type ToolDeps } from "./result.ts";
import { monthTotals, savedMatch, type MonthTotal } from "./spending-group-reads.ts";
import { formatStatus, type GroupFacts, type GroupResult } from "./spending-groups-status-format.ts";
import { resolveGroupStore } from "./spending-groups.ts";
import { currencyError, knownCardsOf, messageOf, oneCurrency, type KnownCards } from "./transaction-guards.ts";
import { validationMessage } from "./transaction-input.ts";

export const GET_SPENDING_GROUPS_STATUS_DESCRIPTION = `Reports where every saved spending group stands this month (or a past month): what it spent, against its limit, against earlier months, in one call.

Use this tool when:
- The user asks how a group or their limits are doing, such as whether delivery is over budget this month.
- You run a periodic check (daily, weekly) and must decide whether anything deserves a message to the user.

Returns: \`month\`, \`asOf\` (today, or the month's last day for a past month), \`daysElapsed\` and \`daysInMonth\`, then one entry per group, the ones over their limit first, then approaching, ok, without a limit, and last the ones with a \`problem\`. Each group has \`spent\` and \`rows\` for the month, \`largest\` (the biggest purchase and its share of \`spent\`), \`limit\` (\`amount\`, \`usedPercent\`, \`remaining\`, \`status\`: \`ok\`, \`approaching\` from 80%, \`over\` only past the limit), \`byThisDay\` (what each earlier month whose data is complete had spent by the same day, and its total, newest first), \`vsAverage\` for a group without a limit (against the average of the previous 3 complete months), \`dataThrough\` (per connection holding the group's rows, the day before its last sync) and \`staleConnections\`. Groups count card purchases by purchase date, never by bill, so \`spent\` equals \`summarizeTransactions\` with the group and the same month; use \`getBillSummary\` for bills. Only spending counts toward the limit; money set aside is shown as \`saved\` (\`deposited\`, \`withdrawn\`, \`net\`), never as spending. \`status\` comes from what was actually spent, never from a pace: one purchase early in the month is not a trend, so never project a linear pace yourself. A group with \`problem\` has no numbers and needs \`updateSpendingGroup\`. \`projection\` says where the month is likely to end. \`committed\` is what was spent plus \`scheduledUpcoming\`: instalments and recurring charges expected this month that have not posted, each \`late: true\` once its day is on or before \`cutoff\`, the day the group's fresh connections have data through. \`expected\` adds the median of what the group usually spent on everything else after that same day in its fully covered earlier months (\`usualVariableRest\`), and \`min\`/\`max\` the smallest and largest of those. With fewer than 3 fully covered months the projection has \`available: false\` and a \`reason\`, and still \`committed\`. \`incomplete: true\` with \`staleConnections\` means a stale bank holds rows of this group in the months used and is left out of the projection, so say the figure may be low. You decide whether anything is worth telling the user.`;

const EARLIEST_DATE = "0001-01-01";

const statusInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u, "must be YYYY-MM").optional(),
  groups: z.array(z.string().min(1)).min(1).optional(),
});

type StatusInput = z.infer<typeof statusInput>;

const TOOL = "getSpendingGroupsStatus";

export function registerGetSpendingGroupsStatus(server: McpServer, deps: ToolDeps): void {
  server.registerTool(TOOL, { description: GET_SPENDING_GROUPS_STATUS_DESCRIPTION, inputSchema: statusInput }, async (input) => handleGetSpendingGroupsStatus(deps, input));
}

export async function handleGetSpendingGroupsStatus(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const prepared = prepare(deps, rawInput, Date.now());
  if (!prepared.ok) {
    return prepared.result;
  }
  const { log, startedAt } = prepared;
  try {
    return await run(deps, prepared);
  } catch (error) {
    return finishToolError(log, startedAt, `Cannot read transactions: ${messageOf(error)}`, { outcome: "failure" });
  }
}

type Prepared =
  | {
      readonly ok: true;
      readonly source: Extract<Source, { readonly ok: true }>;
      readonly reader: TransactionReader;
      readonly log: Logger;
      readonly startedAt: number;
      readonly month: string;
      readonly groups: readonly StoredSpendingGroup[];
    }
  | { readonly ok: false; readonly result: CallToolResult };

/** Parse the input, narrow the dependencies, and settle which month and which groups. */
function prepare(deps: ToolDeps, rawInput: unknown, startedAt: number): Prepared {
  const parsed = statusInput.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, result: finishToolError(deps.log, startedAt, validationMessage(parsed.error).replace("Invalid transaction filters", "Invalid status request"), { tool: TOOL, outcome: "invalid-input" }) };
  }
  const resolved = resolveGroupStore(deps, startedAt, TOOL);
  if (!resolved.ok) {
    return resolved;
  }
  const { ready } = resolved;
  if (deps.reader === null) {
    return { ok: false, result: finishToolError(ready.log, startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" }) };
  }
  const request = requestOf(deps, ready.store, parsed.data);
  if (!request.ok) {
    return { ok: false, result: finishToolError(ready.log, startedAt, request.message, { outcome: "invalid-input" }) };
  }
  return { ok: true, source: ready.source, reader: deps.reader, log: ready.log, startedAt, month: request.month, groups: request.groups };
}

async function run(deps: ToolDeps, prepared: Extract<Prepared, { readonly ok: true }>): Promise<CallToolResult> {
  const { reader, log, startedAt } = prepared;
  const loaded = await reader.load(prepared.source.connections);
  if (loaded.accounts.length > 0 && oneCurrency(loaded.accounts) === null) {
    return currencyError(log, startedAt, loaded.accounts);
  }
  const context = readContext({ deps, reader, loaded, month: prepared.month });
  const response = formatStatus({ ...context, groups: evaluateAll(context, prepared.groups), unavailable: loaded.unavailable });
  log.info({ durationMs: Date.now() - startedAt, outcome: "ok", groups: prepared.groups.length }, `${TOOL} finished`);
  return textResult(response);
}

type Request =
  | { readonly ok: true; readonly month: string; readonly groups: readonly StoredSpendingGroup[] }
  | { readonly ok: false; readonly message: string };

/** The month asked for, never after the current one, and the groups named, every saved one by default. */
function requestOf(deps: ToolDeps, store: SpendingGroupStore, input: StatusInput): Request {
  const current = todayIn(deps.clock).slice(0, 7);
  const month = input.month ?? current;
  if (month > current) {
    return { ok: false, message: `Invalid status request: month must not be after the current month (${current}).` };
  }
  const saved = store.list();
  if (input.groups === undefined) {
    return { ok: true, month, groups: saved };
  }
  const byKey = new Map(saved.map((group) => [nameKey(group.name), group]));
  const unknown = input.groups.find((name) => !byKey.has(nameKey(name)));
  if (unknown !== undefined) {
    return { ok: false, message: `No spending group named "${unknown}". Saved groups: ${saved.map(({ name }) => name).join(", ") || "none"}.` };
  }
  return { ok: true, month, groups: saved.filter((group) => input.groups?.some((name) => nameKey(name) === nameKey(group.name))) };
}

/** What every group's evaluation shares, read once per call. */
export type StatusContext = {
  readonly reader: TransactionReader;
  readonly accounts: readonly Account[];
  readonly cards: KnownCards;
  readonly today: string;
  readonly month: string;
  readonly asOf: string;
  /** The 6 full months before `month`, then `month`. */
  readonly months: readonly PreviewMonth[];
  readonly freshness: ReadonlyMap<string, ConnectionFreshness>;
  /** Every cached row up to the month's end, ignoring any match. */
  readonly cacheRows: readonly DerivedTransaction[];
  readonly dataFrom: ReadonlyMap<string, string>;
  /** Detected the way `listRecurringPayments` detects them. */
  readonly recurrences: readonly RecurringPayment[];
  /** Every card's instalment purchases. */
  readonly plans: readonly PlanGroup[];
};

type ContextOptions = {
  readonly deps: ToolDeps;
  readonly reader: TransactionReader;
  readonly loaded: LoadResult;
  readonly month: string;
};

function readContext(options: ContextOptions): StatusContext {
  const { deps, reader, loaded, month } = options;
  const today = todayIn(deps.clock);
  let asOf = dayInMonth(month, 31);
  if (month === today.slice(0, 7)) {
    asOf = today;
  }
  const accounts = loaded.accounts;
  const accountIds = accounts.map(({ id }) => id);
  const cacheRows = reader.query({ accountIds, from: EARLIEST_DATE, to: dayInMonth(month, 31) });
  const detection = detectRecurringPayments({ rows: cacheRows.filter((row) => row.localDate <= today), dataThrough: reader.dataThrough(accountIds, today) });
  return {
    reader,
    accounts,
    cards: knownCardsOf(deps.namedCards),
    today,
    month,
    asOf,
    months: previewMonths(asOf),
    freshness: connectionFreshness(accounts, deps.clock.now(), today),
    cacheRows,
    dataFrom: dataFrom(cacheRows),
    recurrences: detection.debits,
    plans: plansOf(accounts, cacheRows),
  };
}

/** A counter that restarts at 1 is a fee recurring detection already owns (ADR 0009), so it is left out here to be counted once. */
function plansOf(accounts: readonly Account[], rows: readonly DerivedTransaction[]): readonly PlanGroup[] {
  return accounts
    .filter((account) => account.type === ACCOUNT_TYPES.credit)
    .flatMap((card) => identifyPlans(rows.filter((row) => row.accountId === card.id)).groups)
    .filter(({ renewal, renewed }) => !renewal && !renewed)
    .map(({ group }) => group);
}

/** Every group on its own (ADR-0019): one that cannot be evaluated becomes its own `problem`, and the others come out whole. */
function evaluateAll(context: StatusContext, groups: readonly StoredSpendingGroup[]): readonly GroupResult[] {
  return groups.map((group) => evaluate(context, group)).sort((left, right) => bySeverity(severityKey(left), severityKey(right)));
}

function severityKey(result: GroupResult): Parameters<typeof bySeverity>[0] {
  const key = nameKey(result.group.name);
  if (!("facts" in result)) {
    return { nameKey: key, spentCents: 0, limit: null, problem: true };
  }
  return { nameKey: key, spentCents: result.facts.spentCents, limit: result.facts.limit, problem: false };
}

function evaluate(context: StatusContext, group: StoredSpendingGroup): GroupResult {
  try {
    const saved = savedMatch(group, context);
    if (!saved.ok) {
      return { group, problem: saved.problem };
    }
    return { group, facts: measure(context, group, saved.match) };
  } catch (error) {
    return { group, problem: `Cannot evaluate: ${messageOf(error)}` };
  }
}

/**
 * One group's month. The membership read (the group's rows over the whole
 * cache) only says which connections hold them; every amount comes from
 * `monthTotals`, the read `summarizeTransactions` makes.
 */
function measure(context: StatusContext, group: StoredSpendingGroup, match: TransactionMatch): GroupFacts {
  const { reader, accounts, today, months, freshness } = context;
  const members = reader.query({ accountIds: accounts.map(({ id }) => id), from: EARLIEST_DATE, to: lastDayOf(months), match });
  const totals = monthTotals({ reader, accounts, match, months, today });
  const current = totals[totals.length - 1] as MonthTotal;
  const history = totals.slice(0, -1);
  const windowConnections = connectionsOf(members.filter((row) => row.localDate >= (months[0]?.startDate ?? today)));
  const covered = coveredMonths(history, windowConnections, freshness, context.dataFrom);
  const spentCents = current.totals.spentCents;
  const window = { members, windowConnections, current, covered, spentCents };
  return {
    spentCents,
    rows: current.rows.length,
    largest: largestRow(current.rows, today),
    saved: current.totals.saved,
    limit: limitOf(group, spentCents),
    byThisDay: byThisDay([...covered].reverse(), calendarParts(context.asOf).day, today),
    vsAverage: averageOf(group, spentCents, history.slice(-3).filter((month) => covered.includes(month))),
    dataThrough: windowConnections.map((connectionId) => ({ connectionId, through: freshness.get(connectionId)?.through ?? null })),
    staleConnections: connectionsOf(members).flatMap((connectionId) => staleEntry(freshness, connectionId)),
    projection: projectionOf(context, window),
  };
}

type GroupWindow = {
  readonly members: readonly DerivedTransaction[];
  readonly windowConnections: readonly string[];
  readonly current: MonthTotal;
  readonly covered: readonly MonthTotal[];
  readonly spentCents: number;
};

/**
 * The projection reads only fresh connections for the cut-off, the coverage
 * and the usual rest; `spent` and `committed` keep every posted row, because
 * it is real money. A stale connection with rows of the group in the window
 * marks the projection incomplete (ADR-0019).
 */
function projectionOf(context: StatusContext, window: GroupWindow): Projection {
  const { freshness, asOf, month, today } = context;
  const fresh = freshConnections(window.windowConnections, freshness);
  const cutoff = cutoffOf(asOf, fresh.flatMap(({ through }) => through ?? []));
  const scheduled = scheduledIds(window.members, context.recurrences);
  const freshIds = new Set(fresh.map(({ connectionId }) => connectionId));
  const cutoffDay = cutoffDayIn(month, cutoff);
  const history = window.covered.map((covered) => variableRest({ month: covered.month, rows: covered.rows.filter((row) => freshIds.has(row.connectionId)) }, cutoffDay, scheduled, today));
  return projectMonth({
    month,
    spentCents: window.spentCents,
    scheduled: scheduledUpcoming({ plans: context.plans, recurrences: context.recurrences, groupIds: new Set(window.members.map(({ id }) => id)), month, cutoff, today }),
    history,
    cutoff,
    stale: window.windowConnections.flatMap((connectionId) => staleEntry(freshness, connectionId)),
  });
}

/** The cut-off as a day of the status month; 0 when it falls before the month, so the whole month is still to come. */
function cutoffDayIn(month: string, cutoff: string): number {
  if (cutoff < `${month}-01`) {
    return 0;
  }
  return calendarParts(cutoff).day;
}

function lastDayOf(months: readonly PreviewMonth[]): string {
  return months.at(-1)?.endDate ?? EARLIEST_DATE;
}

function connectionsOf(rows: readonly DerivedTransaction[]): readonly string[] {
  return [...new Set(rows.map(({ connectionId }) => connectionId))].sort();
}

function staleEntry(freshness: ReadonlyMap<string, ConnectionFreshness>, connectionId: string): readonly ConnectionFreshness[] {
  const entry = freshness.get(connectionId);
  if (entry === undefined || !entry.stale) {
    return [];
  }
  return [entry];
}

function limitOf(group: StoredSpendingGroup, spentCents: number): GroupFacts["limit"] {
  if (group.monthlyLimitCents === null) {
    return null;
  }
  return limitStatus(spentCents, group.monthlyLimitCents);
}

function averageOf(group: StoredSpendingGroup, spentCents: number, previous: readonly { readonly totals: { readonly spentCents: number } }[]): GroupFacts["vsAverage"] {
  if (group.monthlyLimitCents !== null) {
    return null;
  }
  return vsAverage(spentCents, previous.map(({ totals }) => totals.spentCents));
}
