import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { ACCOUNT_TYPES, type Account } from "../../core/account.ts";
import { CARD_TYPES, isHolderCard, type CardMember, type NamedCard } from "../../core/cards.ts";
import type { CardSeen, Logger, NamedCardFields, NamedCardStore } from "../../core/contracts.ts";
import { nameKey } from "../../core/name-key.ts";
import { cardLastFourProblem } from "../../core/transaction-match.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import type { Source } from "../source.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { messageOf, unavailableRefusal } from "./transaction-guards.ts";
import { validationMessage } from "./transaction-input.ts";

export const SAVE_CARD_DESCRIPTION = `Saves a name for a card: whose it is or what it is for ("Cartão da Ana"), its type (\`titular\`, \`adicional\` or \`virtual\`), and the card numbers it covers, each an account plus the card's last 4 digits. Kept in the user's own data, never lost when the cache is rebuilt.

Use this tool when:
- The user says whose a card is, or that a number is a virtual card, so spending by card can show the name.
- A card was reissued with a new number and its spending should stay under the same name.

Returns: \`created: true\` and the saved card with its \`id\`. Call \`listCards\` first to find the numbers: Pluggy doesn't say whose a card is, nor whether it is an additional physical card or a virtual one. A number belongs to one name at most, a name another card already has (accents and case aside) is refused, and the account must be a connected credit card. A number with no purchases yet is fine. Once saved, \`match\` takes \`{ "card": "<name>" }\` or \`{ "cardId": "<id>" }\`, and spending grouped by card shows the name.`;

export const UPDATE_CARD_DESCRIPTION = `Changes a saved card's name, type or numbers, by id.

Use this tool when:
- A card got a new number, or the user wants to rename it or change its type.

Returns: the updated card. \`cards\` replaces the whole list of numbers, so pass the old ones too when adding one. Fields you leave out keep their value. A rename also rewrites the saved spending groups whose \`match\` used the old name, listed in \`groupsRenamed\`; groups that use the card's id need no change.`;

export const DELETE_CARD_DESCRIPTION = `Deletes a saved card name by id. Transactions are never touched.

Use this tool when:
- The user no longer wants a card named.

Returns: the id and how many cards were deleted (0 when none had that id). \`groupsNaming\` lists the saved spending groups whose \`match\` still uses the card; they report a \`problem\` until you fix them with \`updateSpendingGroup\`.`;

export const LIST_CARDS_DESCRIPTION = `Lists the cards the user named, and every card number seen on a connected credit card account.

Use this tool when:
- Before saving a card name, to find the account and last 4 digits it should cover.
- You need a card's name or id for \`match\`, or its id to update or delete it.

Returns: \`namedCards\`, each with \`id\`, \`name\`, \`type\` and its numbers (\`accountId\` and \`lastFour\`), and \`cards\`, one entry per number seen in the cache: \`accountId\`, \`account\` (institution and account name), \`lastFour\`, how many \`rows\` carry it, \`firstSeen\` and \`lastSeen\`, \`ownCard: true\` on the account holder's own card (its last 4 digits match the account number), and \`name\` and \`type\` when it was named. Rows without a card number appear once per account without \`lastFour\`. Sorted by account, then most used first.`;

const nameInput = z.string().trim().min(1).max(60);
const typeInput = z.enum([CARD_TYPES.holder, CARD_TYPES.additional, CARD_TYPES.virtual]);
const idInput = z.string().min(1);

const lastFourInput = z.string().superRefine((value, context) => {
  if (value === "none" || cardLastFourProblem(value) !== null) {
    context.addIssue({ code: "custom", message: "must be the last 4 digits of a card" });
  }
}).transform((value) => value.replace(/\D/gu, ""));

const membersInput = z.array(z.strictObject({ accountId: z.string().min(1), lastFour: lastFourInput })).min(1).max(20);

const saveInput = z.object({ name: nameInput, type: typeInput, cards: membersInput });
const updateInput = z.object({ id: idInput, name: nameInput.optional(), type: typeInput.optional(), cards: membersInput.optional() });
const deleteInput = z.object({ id: idInput });

type SaveInput = z.infer<typeof saveInput>;
type UpdateInput = z.infer<typeof updateInput>;

export function registerSaveCard(server: McpServer, deps: ToolDeps): void {
  server.registerTool("saveCard", { description: SAVE_CARD_DESCRIPTION, inputSchema: saveInput }, async (input) => handleSaveCard(deps, input));
}

export function registerUpdateCard(server: McpServer, deps: ToolDeps): void {
  server.registerTool("updateCard", { description: UPDATE_CARD_DESCRIPTION, inputSchema: updateInput }, async (input) => handleUpdateCard(deps, input));
}

export function registerDeleteCard(server: McpServer, deps: ToolDeps): void {
  server.registerTool("deleteCard", { description: DELETE_CARD_DESCRIPTION, inputSchema: deleteInput }, async (input) => handleDeleteCard(deps, input));
}

export function registerListCards(server: McpServer, deps: ToolDeps): void {
  server.registerTool("listCards", { description: LIST_CARDS_DESCRIPTION }, async () => handleListCards(deps));
}

type Ready = {
  readonly source: Extract<Source, { readonly ok: true }>;
  readonly store: NamedCardStore;
  readonly log: Logger;
  readonly startedAt: number;
};

type Begun<Input> = { readonly ok: true; readonly ready: Ready; readonly input: Input } | { readonly ok: false; readonly result: CallToolResult };

/** Parse the input, then resolve the source and the card store: the first steps of every card tool. */
function begin<Input>(deps: ToolDeps, rawInput: unknown, schema: z.ZodType<Input>, tool: string): Begun<Input> {
  const startedAt = Date.now();
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    const message = validationMessage(parsed.error).replace("Invalid transaction filters", "Invalid card");
    return { ok: false, result: finishToolError(deps.log, startedAt, message, { tool, outcome: "invalid-input" }) };
  }
  const log = deps.log.child({ tool });
  if (!deps.source.ok) {
    return { ok: false, result: finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length }) };
  }
  if (deps.namedCards === null || deps.namedCards === undefined) {
    return { ok: false, result: finishToolError(log, startedAt, "Card name storage is unavailable.", { outcome: "store-unavailable" }) };
  }
  return { ok: true, ready: { source: deps.source, store: deps.namedCards, log, startedAt }, input: parsed.data };
}

type Loaded = { readonly ok: true; readonly reader: TransactionReader; readonly accounts: readonly Account[] } | { readonly ok: false; readonly result: CallToolResult };

/** The connected accounts; a connection that cannot answer refuses the call, since its cards would look unknown. */
async function loadAccounts(deps: ToolDeps, ready: Ready): Promise<Loaded> {
  if (deps.reader === null) {
    return { ok: false, result: finishToolError(ready.log, ready.startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" }) };
  }
  const loaded = await deps.reader.load(ready.source.connections);
  const unavailable = unavailableRefusal(loaded.unavailable);
  if (unavailable !== null) {
    return { ok: false, result: finishToolError(ready.log, ready.startedAt, unavailable.message, unavailable.fields) };
  }
  return { ok: true, reader: deps.reader, accounts: loaded.accounts };
}

/** Runs `work`, turning anything it throws into a readable refusal. */
async function guarded(ready: Ready, what: string, work: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await work();
  } catch (error) {
    return finishToolError(ready.log, ready.startedAt, `Cannot ${what}: ${messageOf(error)}`, { outcome: "failure" });
  }
}

function refuse(ready: Ready, message: string, outcome: string): CallToolResult {
  return finishToolError(ready.log, ready.startedAt, message, { outcome });
}

type Check = { readonly ready: Ready; readonly accounts: readonly Account[]; readonly members: readonly CardMember[]; readonly name: string; readonly id: string | null };

/** The first reason the numbers or the name cannot be saved for card `id` (`null` for a new card), or `null`. */
function membersRefusal(check: Check): CallToolResult | null {
  const credit = new Set(check.accounts.filter((account) => account.type === ACCOUNT_TYPES.credit).map((account) => account.id));
  const seen = new Set<string>();
  for (const [index, member] of check.members.entries()) {
    const refusal = memberRefusal(check, { index, member, credit, seen });
    if (refusal !== null) {
      return refusal;
    }
  }
  return nameTaken(check.ready, check.name, check.id);
}

type MemberCheck = { readonly index: number; readonly member: CardMember; readonly credit: ReadonlySet<string>; readonly seen: Set<string> };

function memberRefusal(check: Check, { index, member, credit, seen }: MemberCheck): CallToolResult | null {
  const where = `the card ending ${member.lastFour} on ${member.accountId}`;
  if (!credit.has(member.accountId)) {
    return refuse(check.ready, `Invalid card: cards.${String(index)}.accountId ${member.accountId} is not a connected credit card account.`, "invalid-input");
  }
  const key = `${member.accountId}/${member.lastFour}`;
  if (seen.has(key)) {
    return refuse(check.ready, `Invalid card: cards.${String(index)} repeats ${where}.`, "invalid-input");
  }
  seen.add(key);
  const owner = check.ready.store.memberOwner(member.accountId, member.lastFour);
  if (owner !== null && owner.id !== check.id) {
    return refuse(check.ready, `The card ending ${member.lastFour} on ${member.accountId} is already saved as "${owner.name}" (${owner.id}). Change that card with updateCard.`, "card-taken");
  }
  return null;
}

/** A refusal naming the card that already has a name, or `null` when the name is free (or is `id`'s own). */
function nameTaken(ready: Ready, name: string, id: string | null): CallToolResult | null {
  const existing = ready.store.byNameKey(nameKey(name));
  if (existing === null || existing.id === id) {
    return null;
  }
  return refuse(ready, `A card named "${existing.name}" (${existing.id}) already exists. Choose another name, or change that card with updateCard.`, "name-taken");
}

export async function handleSaveCard(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const begun = begin(deps, rawInput, saveInput, "saveCard");
  if (!begun.ok) {
    return begun.result;
  }
  const { ready, input } = begun;
  return guarded(ready, "save the card", async () => save(deps, ready, input));
}

async function save(deps: ToolDeps, ready: Ready, input: SaveInput): Promise<CallToolResult> {
  const loaded = await loadAccounts(deps, ready);
  if (!loaded.ok) {
    return loaded.result;
  }
  const refusal = membersRefusal({ ready, accounts: loaded.accounts, members: input.cards, name: input.name, id: null });
  if (refusal !== null) {
    return refusal;
  }
  const card = ready.store.insert({ name: input.name, nameKey: nameKey(input.name), type: input.type, members: input.cards });
  ready.log.info({ durationMs: Date.now() - ready.startedAt, outcome: "ok" }, "saveCard finished");
  return textResult({ created: true, card });
}

export async function handleUpdateCard(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const begun = begin(deps, rawInput, updateInput, "updateCard");
  if (!begun.ok) {
    return begun.result;
  }
  const { ready, input } = begun;
  const stored = ready.store.byId(input.id);
  if (stored === null) {
    return refuse(ready, `No card with id ${input.id}. listCards gives the saved ids.`, "unknown-card");
  }
  return guarded(ready, "update the card", async () => update(deps, ready, { stored, input }));
}

async function update(deps: ToolDeps, ready: Ready, change: { readonly stored: NamedCard; readonly input: UpdateInput }): Promise<CallToolResult> {
  const fields = mergedFields(change.stored, change.input);
  const loaded = await loadAccounts(deps, ready);
  if (!loaded.ok) {
    return loaded.result;
  }
  const refusal = membersRefusal({ ready, accounts: loaded.accounts, members: fields.members, name: fields.name, id: change.stored.id });
  if (refusal !== null) {
    return refusal;
  }
  const updated = ready.store.update(change.stored.id, fields);
  if (updated === null) {
    return refuse(ready, `No card with id ${change.stored.id}. listCards gives the saved ids.`, "unknown-card");
  }
  ready.log.info({ durationMs: Date.now() - ready.startedAt, outcome: "ok" }, "updateCard finished");
  return textResult({ card: updated.card, groupsRenamed: nonEmpty(updated.groupsRenamed) });
}

/** Every field the update writes: what was given, and the stored value for what was left out. */
function mergedFields(stored: NamedCard, input: UpdateInput): NamedCardFields {
  const name = input.name ?? stored.name;
  return { name, nameKey: nameKey(name), type: input.type ?? stored.type, members: input.cards ?? stored.members };
}

export async function handleDeleteCard(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const begun = begin(deps, rawInput, deleteInput, "deleteCard");
  if (!begun.ok) {
    return begun.result;
  }
  const { ready, input } = begun;
  return guarded(ready, "delete the card", async () => {
    const result = ready.store.delete(input.id);
    return textResult({ id: input.id, deleted: result.deleted, groupsNaming: nonEmpty(result.groupsNaming) });
  });
}

function nonEmpty(names: readonly string[]): readonly string[] | undefined {
  if (names.length === 0) {
    return undefined;
  }
  return names;
}

export async function handleListCards(deps: ToolDeps): Promise<CallToolResult> {
  const begun = begin(deps, {}, z.object({}), "listCards");
  if (!begun.ok) {
    return begun.result;
  }
  const { ready } = begun;
  return guarded(ready, "list the cards", async () => {
    const loaded = await loadAccounts(deps, ready);
    if (!loaded.ok) {
      return loaded.result;
    }
    const namedCards = ready.store.list();
    const cards = loaded.accounts.filter((account) => account.type === ACCOUNT_TYPES.credit);
    const seen = loaded.reader.cardsSeen(cards.map((account) => account.id));
    return textResult({ namedCards, cards: seenCards(seen, cards, namedCards) });
  });
}

type SeenEntry = { readonly label: string; readonly seen: CardSeen; readonly entry: Readonly<Record<string, unknown>> };

/** Each number seen, labelled with its account, the holder mark and the name it was saved under. */
function seenCards(seen: readonly CardSeen[], accounts: readonly Account[], namedCards: readonly NamedCard[]): readonly Readonly<Record<string, unknown>>[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const names = new Map(namedCards.flatMap((card) => card.members.map((member) => [`${member.accountId}/${member.lastFour}`, card] as const)));
  const entries = seen.flatMap((card) => {
    const account = byId.get(card.accountId);
    if (account === undefined) {
      return [];
    }
    return [seenEntry(card, account, names.get(`${card.accountId}/${String(card.lastFour)}`))];
  });
  return entries.sort(bySeenOrder).map(({ entry }) => entry);
}

function seenEntry(card: CardSeen, account: Account, named: NamedCard | undefined): SeenEntry {
  const label = `${account.institution} · ${account.name}`;
  let ownCard: true | undefined;
  if (isHolderCard(account, card.lastFour)) {
    ownCard = true;
  }
  const entry = { accountId: card.accountId, account: label, lastFour: card.lastFour, ownCard, rows: card.rows, firstSeen: card.firstSeen, lastSeen: card.lastSeen, ...nameFields(named) };
  return { label, seen: card, entry };
}

function nameFields(named: NamedCard | undefined): Readonly<Record<string, string>> {
  if (named === undefined) {
    return {};
  }
  return { name: named.name, type: named.type };
}

/** By account label, then most rows first, then by last four with the no-number entry last. */
function bySeenOrder(left: SeenEntry, right: SeenEntry): number {
  const byLabel = left.label.localeCompare(right.label);
  if (byLabel !== 0) {
    return byLabel;
  }
  const byRows = right.seen.rows - left.seen.rows;
  if (byRows !== 0) {
    return byRows;
  }
  return lastFourOrder(left.seen.lastFour) - lastFourOrder(right.seen.lastFour);
}

/** Last fours in numeric order, the no-number entry after every number. */
function lastFourOrder(lastFour: string | null): number {
  if (lastFour === null) {
    return Number.POSITIVE_INFINITY;
  }
  return Number(lastFour);
}
