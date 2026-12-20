import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { Account } from "../../core/account.ts";
import { aggregate } from "../../core/aggregate.ts";
import { previewMonths, type PreviewMonth } from "../../core/calendar.ts";
import type { Logger, SpendingGroupFields, SpendingGroupStore, StoredSpendingGroup } from "../../core/contracts.ts";
import { todayIn } from "../../core/date.ts";
import { nameKey } from "../../core/name-key.ts";
import { overlapWith } from "../../core/spending-groups.ts";
import { normalizeMatch, type RawTransactionMatch, type TransactionMatch } from "../../core/transaction-match.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import { toDecimal } from "../format.ts";
import type { Source } from "../source.ts";
import { MATCH_DESCRIPTION, matchInput } from "./match-input.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { monthTotals, savedMatch, type SavedMatch } from "./spending-group-reads.ts";
import { readSpendingPeriod } from "./spending-period.ts";
import { knownCardsOf, messageOf, spendingGuards, type KnownCards } from "./transaction-guards.ts";
import { validationMessage } from "./transaction-input.ts";

export const SAVE_SPENDING_GROUP_DESCRIPTION = `Saves a spending group: a name, what it is for, a \`match\` that says which transactions count, and an optional monthly limit, kept in the user's own data and never lost when the cache is rebuilt.

Use this tool when:
- The user wants to keep track of one kind of spending over time (delivery, the car, Uber and 99), with or without a monthly limit.
- You checked a \`match\` with \`previewSpendingGroup\` and the user wants to keep it.

Returns: \`created: true\` and the saved group with its \`id\`. Call \`listSpendingGroups\` first: a name another group already has (accents and case aside) is refused. When more than half of the rows the new match catches in the last 6 full months plus the current one are already in one saved group, nothing is created and you get \`created: false\` with \`overlapsWith\` (that group's id and name, \`sharedRows\` out of \`newRows\`, and \`sharedSpent\`). Ask the user whether they meant that group; pass \`force: true\` only when they want both. \`monthlyLimitCents\` is in cents, so R$ 300 is \`30000\`.

${MATCH_DESCRIPTION}`;

export const UPDATE_SPENDING_GROUP_DESCRIPTION = `Changes a saved spending group's name, purpose, match or monthly limit, by id.

Use this tool when:
- The user wants to rename a group, change its limit or remove it (\`monthlyLimitCents: null\`).
- A group's \`match\` catches too much or too little, or the group has a \`problem\` that needs a new \`match\`.

Returns: the updated group. When the \`match\` changed, \`matchChange.months\` holds the last 6 full months plus the current one (marked \`partial\`), each with what the group spent \`before\` and \`after\`, card purchases by purchase date, so you can show the user what the change does. \`before\` is missing when the old match no longer works, and \`previousProblem\` says why. Fields you leave out keep their value.

${MATCH_DESCRIPTION}`;

export const DELETE_SPENDING_GROUP_DESCRIPTION = `Deletes a saved spending group by id.

Use this tool when:
- The user no longer wants to track a group.

Returns: the id and how many groups were deleted (0 when none had that id). Transactions are never touched.`;

export const LIST_SPENDING_GROUPS_DESCRIPTION = `Lists the saved spending groups with their purpose, \`match\` and monthly limit, without reading any transaction.

Use this tool when:
- Before saving a group, to reuse one that already exists instead of creating a near copy.
- You need a group's id to update or delete it, or its \`match\` to reason about what it catches.

Returns: every group sorted by name, with \`id\`, \`name\`, \`purpose\`, \`match\`, \`monthlyLimit\` (omitted when there is none), \`createdAt\` and \`updatedAt\`. A group whose saved \`match\` today's rules refuse carries \`problem\`, which \`updateSpendingGroup\` fixes. For what each group spent, use \`getSpendingGroupsStatus\`.`;

const nameInput = z.string().trim().min(1).max(60);
const purposeInput = z.string().trim().min(1).max(300);
const limitInput = z.number().int().positive();
const idInput = z.string().min(1);

const saveInput = z.object({
  name: nameInput,
  purpose: purposeInput,
  match: matchInput,
  monthlyLimitCents: limitInput.optional(),
  force: z.boolean().optional(),
});

const updateInput = z.object({
  id: idInput,
  name: nameInput.optional(),
  purpose: purposeInput.optional(),
  match: matchInput.optional(),
  monthlyLimitCents: limitInput.nullable().optional(),
});

const deleteInput = z.object({ id: idInput });

type SaveInput = z.infer<typeof saveInput>;
type UpdateInput = z.infer<typeof updateInput>;

export function registerSaveSpendingGroup(server: McpServer, deps: ToolDeps): void {
  server.registerTool("saveSpendingGroup", { description: SAVE_SPENDING_GROUP_DESCRIPTION, inputSchema: saveInput }, async (input) => handleSaveSpendingGroup(deps, input));
}

export function registerUpdateSpendingGroup(server: McpServer, deps: ToolDeps): void {
  server.registerTool("updateSpendingGroup", { description: UPDATE_SPENDING_GROUP_DESCRIPTION, inputSchema: updateInput }, async (input) => handleUpdateSpendingGroup(deps, input));
}

export function registerDeleteSpendingGroup(server: McpServer, deps: ToolDeps): void {
  server.registerTool("deleteSpendingGroup", { description: DELETE_SPENDING_GROUP_DESCRIPTION, inputSchema: deleteInput }, async (input) => handleDeleteSpendingGroup(deps, input));
}

export function registerListSpendingGroups(server: McpServer, deps: ToolDeps): void {
  server.registerTool("listSpendingGroups", { description: LIST_SPENDING_GROUPS_DESCRIPTION }, async () => handleListSpendingGroups(deps));
}

type Ready = {
  readonly source: Extract<Source, { readonly ok: true }>;
  readonly store: SpendingGroupStore;
  readonly log: Logger;
  readonly startedAt: number;
};

type Resolution = { readonly ok: true; readonly ready: Ready } | { readonly ok: false; readonly result: CallToolResult };

/** The source and the group store every spending-group tool needs. */
export function resolveGroupStore(deps: ToolDeps, startedAt: number, tool: string): Resolution {
  const log = deps.log.child({ tool });
  if (!deps.source.ok) {
    return { ok: false, result: finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length }) };
  }
  if (deps.spendingGroups === null || deps.spendingGroups === undefined) {
    return { ok: false, result: finishToolError(log, startedAt, "Spending group storage is unavailable.", { outcome: "store-unavailable" }) };
  }
  return { ok: true, ready: { source: deps.source, store: deps.spendingGroups, log, startedAt } };
}

type Begun<Input> = { readonly ok: true; readonly ready: Ready; readonly input: Input } | { readonly ok: false; readonly result: CallToolResult };

/** Parse the input, then resolve the store: the first two steps of every spending-group tool. */
function begin<Input>(deps: ToolDeps, rawInput: unknown, schema: z.ZodType<Input>, tool: string): Begun<Input> {
  const startedAt = Date.now();
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    const message = validationMessage(parsed.error).replace("Invalid transaction filters", "Invalid spending group");
    return { ok: false, result: finishToolError(deps.log, startedAt, message, { tool, outcome: "invalid-input" }) };
  }
  const resolved = resolveGroupStore(deps, startedAt, tool);
  if (!resolved.ok) {
    return resolved;
  }
  return { ok: true, ready: resolved.ready, input: parsed.data };
}

type Loaded = { readonly ok: true; readonly reader: TransactionReader; readonly accounts: readonly Account[] } | { readonly ok: false; readonly result: CallToolResult };

/** The connected accounts, refused the way every spending total refuses them, with `match` checked against them. */
async function loadFor(deps: ToolDeps, ready: Ready, match: RawTransactionMatch): Promise<Loaded> {
  if (deps.reader === null) {
    return { ok: false, result: finishToolError(ready.log, ready.startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" }) };
  }
  const loaded = await deps.reader.load(ready.source.connections);
  const guards = spendingGuards(ready.log, ready.startedAt, loaded, { match, cards: knownCardsOf(deps.namedCards) });
  if (!guards.ok) {
    return guards;
  }
  return { ok: true, reader: deps.reader, accounts: loaded.accounts };
}

/** A refusal naming the group that already has a name, or `null` when the name is free (or is `id`'s own). */
function nameTaken(ready: Ready, name: string, id: string | null): CallToolResult | null {
  const existing = ready.store.byNameKey(nameKey(name));
  if (existing === null || existing.id === id) {
    return null;
  }
  const message = `A spending group named "${existing.name}" (${existing.id}) already exists. Choose another name, or change that group with updateSpendingGroup.`;
  return finishToolError(ready.log, ready.startedAt, message, { outcome: "name-taken" });
}

/** Runs `work`, turning anything it throws into a readable refusal. */
async function guarded(ready: Ready, what: string, work: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await work();
  } catch (error) {
    return finishToolError(ready.log, ready.startedAt, `Cannot ${what}: ${messageOf(error)}`, { outcome: "failure" });
  }
}

export async function handleSaveSpendingGroup(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const begun = begin(deps, rawInput, saveInput, "saveSpendingGroup");
  if (!begun.ok) {
    return begun.result;
  }
  const { ready, input } = begun;
  return nameTaken(ready, input.name, null) ?? guarded(ready, "save the spending group", async () => save(deps, ready, input));
}

async function save(deps: ToolDeps, ready: Ready, input: SaveInput): Promise<CallToolResult> {
  const loaded = await loadFor(deps, ready, input.match);
  if (!loaded.ok) {
    return loaded.result;
  }
  const match = normalizeMatch(input.match);
  if (input.force !== true) {
    const overlap = findOverlap({ reader: loaded.reader, store: ready.store, accounts: loaded.accounts, match, cards: knownCardsOf(deps.namedCards), today: todayIn(deps.clock) });
    if (overlap !== null) {
      return textResult({ created: false, overlapsWith: overlap });
    }
  }
  const stored = ready.store.insert({
    name: input.name,
    nameKey: nameKey(input.name),
    purpose: input.purpose,
    matchJson: JSON.stringify(match),
    monthlyLimitCents: input.monthlyLimitCents ?? null,
  });
  ready.log.info({ durationMs: Date.now() - ready.startedAt, outcome: "ok" }, "saveSpendingGroup finished");
  return textResult({ created: true, group: formatGroup(stored, { ok: true, match }) });
}

type OverlapOptions = {
  readonly reader: TransactionReader;
  readonly store: SpendingGroupStore;
  readonly accounts: readonly Account[];
  readonly match: TransactionMatch;
  readonly cards: KnownCards;
  readonly today: string;
};

/**
 * The saved group the new match mostly repeats, over the preview window by
 * purchase date. A saved group whose match no longer works is skipped: it
 * cannot be the one the user meant to reuse.
 */
function findOverlap(options: OverlapOptions): Readonly<Record<string, unknown>> | null {
  const { reader, store, accounts, match, cards, today } = options;
  const months = previewMonths(today);
  const window = { startDate: months[0]?.startDate ?? today, endDate: months.at(-1)?.endDate ?? today };
  const rowsOf = (groupMatch: TransactionMatch) => readSpendingPeriod({ reader, input: { ...window, match: groupMatch }, accounts, cycles: null, today }).rows;
  const newRows = rowsOf(match);
  const existing = store.list().flatMap((group) => {
    const saved = savedMatch(group, { accounts, cards });
    if (!saved.ok) {
      return [];
    }
    return [{ id: group.id, name: group.name, ids: rowsOf(saved.match).map(({ id }) => id) }];
  });
  const spentById = new Map(newRows.map((row) => [row.id, aggregate([row], today).spentCents]));
  const overlap = overlapWith(newRows.map(({ id }) => id), existing, spentById);
  if (overlap === null) {
    return null;
  }
  const { sharedSpentCents, ...rest } = overlap;
  return { ...rest, sharedSpent: toDecimal(sharedSpentCents) };
}

export async function handleUpdateSpendingGroup(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const begun = begin(deps, rawInput, updateInput, "updateSpendingGroup");
  if (!begun.ok) {
    return begun.result;
  }
  const { ready, input } = begun;
  const stored = ready.store.byId(input.id);
  if (stored === null) {
    return finishToolError(ready.log, ready.startedAt, `No spending group with id ${input.id}. listSpendingGroups gives the saved ids.`, { outcome: "unknown-group" });
  }
  const options = { deps, ready, stored, input };
  return nameTaken(ready, input.name ?? stored.name, stored.id) ?? guarded(ready, "update the spending group", async () => update(options));
}

type UpdateOptions = {
  readonly deps: ToolDeps;
  readonly ready: Ready;
  readonly stored: StoredSpendingGroup;
  readonly input: UpdateInput;
};

async function update(options: UpdateOptions): Promise<CallToolResult> {
  const { ready, stored, input } = options;
  const nextJson = changedMatchJson(stored, input.match);
  let change: MatchChange = {};
  if (nextJson !== null && input.match !== undefined) {
    const changed = await matchChange(options, input.match);
    if (!changed.ok) {
      return changed.result;
    }
    change = changed.change;
  }
  const fields = mergedFields(stored, input, nextJson);
  const updated = ready.store.update(stored.id, fields) ?? stored;
  ready.log.info({ durationMs: Date.now() - ready.startedAt, outcome: "ok" }, "updateSpendingGroup finished");
  return textResult({ group: formatGroup(updated, savedMatch(fields, { accounts: null, cards: knownCardsOf(options.deps.namedCards) })), ...change });
}

/** Every field the update writes: what was given, and the stored value for what was left out. */
function mergedFields(stored: StoredSpendingGroup, input: UpdateInput, nextJson: string | null): SpendingGroupFields {
  const name = input.name ?? stored.name;
  return {
    name,
    nameKey: nameKey(name),
    purpose: input.purpose ?? stored.purpose,
    matchJson: nextJson ?? stored.matchJson,
    monthlyLimitCents: nextLimit(stored, input),
  };
}

/** The new match as it would be stored, or `null` when none was given or it is the one already stored. */
function changedMatchJson(stored: StoredSpendingGroup, match: UpdateInput["match"]): string | null {
  if (match === undefined) {
    return null;
  }
  const json = JSON.stringify(normalizeMatch(match));
  if (json === stored.matchJson) {
    return null;
  }
  return json;
}

/** Absent keeps the stored limit; `null` removes it. */
function nextLimit(stored: StoredSpendingGroup, input: UpdateInput): number | null {
  if (input.monthlyLimitCents === undefined) {
    return stored.monthlyLimitCents;
  }
  return input.monthlyLimitCents;
}

type MatchChange = {
  readonly matchChange?: { readonly months: readonly Readonly<Record<string, unknown>>[] };
  readonly previousProblem?: string;
};

type MatchChangeResult = { readonly ok: true; readonly change: MatchChange } | { readonly ok: false; readonly result: CallToolResult };

/** What the group spent each preview month with the old match and with the new one, by purchase date. */
async function matchChange(options: UpdateOptions, next: RawTransactionMatch): Promise<MatchChangeResult> {
  const { deps, ready, stored } = options;
  const loaded = await loadFor(deps, ready, next);
  if (!loaded.ok) {
    return loaded;
  }
  const today = todayIn(deps.clock);
  const months = previewMonths(today);
  const spentBy = (match: TransactionMatch): readonly string[] => monthTotals({ reader: loaded.reader, accounts: loaded.accounts, match, months, today })
    .map(({ totals }) => toDecimal(totals.spentCents));
  const after = spentBy(normalizeMatch(next));
  const previous = savedMatch(stored, { accounts: loaded.accounts, cards: knownCardsOf(deps.namedCards) });
  if (!previous.ok) {
    return { ok: true, change: { matchChange: { months: months.map((month, index) => monthChange(month, undefined, after[index])) }, previousProblem: previous.problem } };
  }
  const before = spentBy(previous.match);
  return { ok: true, change: { matchChange: { months: months.map((month, index) => monthChange(month, before[index], after[index])) } } };
}

function monthChange(month: PreviewMonth, before: string | undefined, after: string | undefined): Readonly<Record<string, unknown>> {
  let partial: true | undefined;
  if (month.partial) {
    partial = true;
  }
  return { month: month.month, before, after, partial };
}

export async function handleDeleteSpendingGroup(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const begun = begin(deps, rawInput, deleteInput, "deleteSpendingGroup");
  if (!begun.ok) {
    return begun.result;
  }
  return textResult({ id: begun.input.id, deleted: begun.ready.store.delete(begun.input.id) });
}

/** Cheap on purpose: no bank call, so `problem` here covers the grammar, the regex policy and the saved cards, not the connected accounts. */
export async function handleListSpendingGroups(deps: ToolDeps): Promise<CallToolResult> {
  const resolved = resolveGroupStore(deps, Date.now(), "listSpendingGroups");
  if (!resolved.ok) {
    return resolved.result;
  }
  const cards = knownCardsOf(deps.namedCards);
  return textResult({ groups: resolved.ready.store.list().map((group) => formatGroup(group, savedMatch(group, { accounts: null, cards }))) });
}

/** A group as every spending-group tool shows it: the stored match as saved, the limit as a decimal, and `problem` when it no longer validates. */
export function formatGroup(group: StoredSpendingGroup, validation: SavedMatch): Readonly<Record<string, unknown>> {
  let monthlyLimit: string | undefined;
  if (group.monthlyLimitCents !== null) {
    monthlyLimit = toDecimal(group.monthlyLimitCents);
  }
  let problem: string | undefined;
  if (!validation.ok) {
    problem = validation.problem;
  }
  return {
    id: group.id,
    name: group.name,
    purpose: group.purpose,
    match: JSON.parse(group.matchJson) as unknown,
    monthlyLimit,
    problem,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
}
