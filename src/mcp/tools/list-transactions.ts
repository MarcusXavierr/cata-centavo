import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { TransactionFilter } from "../../core/contracts.ts";
import { todayIn } from "../../core/date.ts";
import type { SubcategoryGap } from "../../core/subcategory-coverage.ts";
import type { DerivedTransaction } from "../../core/transaction.ts";
import { decodeCursor, encodeCursor } from "../cursor.ts";
import { toDecimal } from "../format.ts";
import { countGapsField, subcategoryField } from "./category-format.ts";
import { readSubcategoryGaps } from "./subcategory-gaps.ts";
import { MATCH_DESCRIPTION } from "./match-input.ts";
import { resolveGroupFilter } from "./spending-group-reads.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { knownCardsOf, matchRefusal } from "./transaction-guards.ts";
import { listTransactionsInput, toTransactionFilter, validationMessage, type ListTransactionsInput } from "./transaction-input.ts";

export const LIST_TRANSACTIONS_DESCRIPTION = `Lists individual transactions over a date range with a bounded page size. To know how much went to or came from something, use summarizeTransactions instead of adding up these rows.

Use this tool when:
- You need the descriptions, amounts and ids behind an aggregate.
- You need to inspect a page of matching transactions before requesting details.
- You need to continue through a large result set with the returned cursor.
- You need the rows for one merchant or person, by passing \`search\` with part of the description (accents and case do not matter) or a CPF/CNPJ, punctuated or not.
- You need to find what has no category yet, by passing \`categories: ["none"]\`.

Returns: Up to 100 transactions ordered newest first, with a cursor when more rows remain. Each row carries its category and \`categorySrc\`, which says where that category came from: \`override\` and \`counterparty\` are the user's own corrections, \`pluggy\` came from the bank data, \`identity\` means the counterparty is the user's own CPF, so it is a transfer between their own accounts, and \`learned\` and \`mcc\` are inferred. Rows also carry \`subcategory\` (\`id\` plus \`label\` in Portuguese and English) when the category source gave something more specific than the group; the key is omitted when there is none. \`categories\` accepts any category id: a group such as \`19000000\` (Transportation) matches everything under it, and a subcategory such as \`19010000\` (Taxi and ride-hailing) matches only that. When \`categories\` names a subcategory, \`withoutSubcategory\` counts the rows of its parent group that have no subcategory in the range, the same on every page. The cursor belongs to the exact filters used for the request, \`search\` and \`match\` included. If a connection is unavailable, available rows are returned with an explicit notice. A bank that \`listSources\` reports as stale is missing its recent rows; say so when it affects the period. \`group\` takes the name of a saved spending group and lists the rows its saved \`match\` catches. It cannot be combined with \`match\`.

${MATCH_DESCRIPTION}`;

export function registerListTransactions(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "listTransactions",
    { description: LIST_TRANSACTIONS_DESCRIPTION, inputSchema: listTransactionsInput },
    async (input) => handleListTransactions(deps, input),
  );
}

export async function handleListTransactions(deps: ToolDeps, input: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const parsed = listTransactionsInput.safeParse(input);
  if (!parsed.success) {
    return finishToolError(deps.log, startedAt, validationMessage(parsed.error), { outcome: "invalid-input" });
  }
  const grouped = resolveGroupFilter(deps.spendingGroups, knownCardsOf(deps.namedCards), parsed.data);
  if (!grouped.ok) {
    return finishToolError(deps.log, startedAt, grouped.message, { outcome: "invalid-input" });
  }
  const log = deps.log.child({ tool: "listTransactions" });
  log.info({}, "listTransactions started");
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }
  if (deps.reader === null) {
    return finishToolError(log, startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" });
  }
  return executeListTransactions({ deps, input: grouped.input, startedAt, log, reader: deps.reader });
}

type ExecuteListOptions = {
  readonly deps: ToolDeps;
  readonly input: ListTransactionsInput;
  readonly startedAt: number;
  readonly log: ToolDeps["log"];
  readonly reader: NonNullable<ToolDeps["reader"]>;
};

async function executeListTransactions(options: ExecuteListOptions): Promise<CallToolResult> {
  const { deps, input, startedAt, log, reader } = options;
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }
  try {
    const loaded = await reader.load(deps.source.connections);
    const refusal = matchRefusal(input.match, loaded.accounts, knownCardsOf(deps.namedCards));
    if (refusal !== null) {
      return finishToolError(log, startedAt, refusal, { outcome: "invalid-input" });
    }
    const filter = toTransactionFilter(input, loaded.accounts);
    const after = cursorPosition(input.cursor, filter);
    if (after.error !== null) {
      return finishToolError(log, startedAt, after.error, { outcome: "invalid-cursor" });
    }
    return listPage({ options, filter, after: after.position, unavailable: loaded.unavailable });
  } catch (error) {
    return finishToolError(log, startedAt, `Cannot list transactions: ${messageOf(error)}`, { outcome: "failure" });
  }
}

type ListPageOptions = {
  readonly options: ExecuteListOptions;
  readonly filter: TransactionFilter;
  readonly after: { readonly localDate: string; readonly id: string } | undefined;
  readonly unavailable: FormatListOptions["unavailable"];
};

/** One page of the filtered rows, one past the limit to know whether a cursor is due. */
function listPage({ options, filter, after, unavailable }: ListPageOptions): CallToolResult {
  const { deps, input, startedAt, log, reader } = options;
  const rows = reader.query(addPage(filter, input.limit, after));
  // Stryker disable next-line ArrayDeclaration: without a grouping the rows are never read.
  const gaps = readSubcategoryGaps({ reader, filter, rows: [], groupBy: undefined, today: todayIn(deps.clock) });
  const response = formatListResponse({ rows, limit: input.limit, filter, unavailable, gaps });

  log.info({ durationMs: Date.now() - startedAt, outcome: "ok", rows: rows.length }, "listTransactions finished");
  return textResult(response);
}

function cursorPosition(cursor: string | undefined, filter: TransactionFilter): {
  readonly position?: { readonly localDate: string; readonly id: string };
  readonly error: string | null;
} {
  if (cursor === undefined) {
    return { error: null };
  }
  const decoded = decodeCursor(cursor, filter);
  if (!decoded.ok) {
    return { error: `Invalid transaction cursor: ${decoded.message}.` };
  }
  return { position: decoded.position, error: null };
}

function addPage(filter: TransactionFilter, limit: number, after: { readonly localDate: string; readonly id: string } | undefined): TransactionFilter {
  if (after === undefined) {
    return { ...filter, limit: limit + 1 };
  }
  return { ...filter, limit: limit + 1, after };
}

type FormatListOptions = {
  readonly rows: readonly DerivedTransaction[];
  readonly limit: number;
  readonly filter: TransactionFilter;
  readonly unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[];
  readonly gaps: readonly SubcategoryGap[] | null;
};

function formatListResponse(options: FormatListOptions): unknown {
  const page = options.rows.slice(0, options.limit);
  let cursor: string | undefined;
  if (options.rows.length > options.limit) {
    const last = page.at(-1);
    if (last !== undefined) {
      cursor = encodeCursor({ localDate: last.localDate, id: last.id }, options.filter);
    }
  }
  let notice: string | undefined;
  if (options.unavailable.length > 0) {
    notice = `Some connections were unavailable: ${options.unavailable.map(({ connectionId }) => connectionId).join(", ")}.`;
  }
  return {
    transactions: page.map((row) => formatListRow(row)),
    withoutSubcategory: countGapsField(options.gaps),
    cursor,
    notice,
  };
}

function formatListRow(row: DerivedTransaction): unknown {
  return {
    id: row.id,
    date: row.localDate,
    descriptionNorm: row.descriptionNorm,
    amount: toDecimal(row.amountCents),
    category: row.category,
    categorySrc: row.categorySrc,
    subcategory: subcategoryField(row.subcategory),
  };
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
