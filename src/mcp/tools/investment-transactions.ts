import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  collectInvestmentHistory,
  compareMovements,
  filterMovements,
  flattenMovements,
  movementKey,
  positionsWithoutHistory,
  summarizeMovements,
  type CollectedInvestmentHistory,
  type MovementFilter,
  type PositionedMovement,
} from "../../core/investment-history.ts";
import { INVESTMENT_MOVEMENT_TYPES } from "../../core/investment-movement.ts";
import { decodeCursor, encodeCursor, type MovementCursorFilter, type MovementCursorPosition } from "../investment-movement-cursor.ts";
import { formatMovement, formatNoHistory, formatTotal } from "./investment-transactions-format.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";

const dateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "must be YYYY-MM-DD");

const listInvestmentTransactionsInput = z
  .object({
    connectionId: z.string().min(1).optional(),
    from: dateInput.optional(),
    to: dateInput.optional(),
    type: z.enum(INVESTMENT_MOVEMENT_TYPES).optional(),
    limit: z.number().int().min(1).max(100).default(100),
    cursor: z.string().min(1).optional(),
  })
  .superRefine((input, context) => {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: a comparison with an absent bound is always false, so the checks only narrow the type
    if (input.from !== undefined && input.to !== undefined && input.to < input.from) {
      // Stryker disable next-line StringLiteral: zod reports a custom issue the same way whatever its code says
      context.addIssue({ code: "custom", path: ["to"], message: "must not be before from" });
    }
  });

type ListInput = z.infer<typeof listInvestmentTransactionsInput>;
type Query = {
  readonly selected: readonly string[];
  readonly filter: MovementFilter;
  readonly cursorFilter: MovementCursorFilter;
  readonly after: MovementCursorPosition | null;
};
type SuccessContext = {
  readonly log: ToolDeps["log"];
  readonly startedAt: number;
  readonly limit: number;
  readonly query: Query;
  readonly collected: CollectedInvestmentHistory;
};
type PreparedQuery = { readonly ok: true; readonly query: Query } | { readonly ok: false; readonly message: string; readonly outcome: string };

export const LIST_INVESTMENT_TRANSACTIONS_DESCRIPTION = `Lists investment movements (contributions, redemptions, tax withheld, transfers) across configured bank connections, with totals per currency and type.

Use this tool when:
- You need how much went into or came out of investments over a period.
- You need the income tax or IOF withheld on redemptions.
- You need the history behind a position.

Returns: Up to limit movements, newest first. Amounts are positive decimal strings and the direction comes from type. gross is the movement amount and net is what reached the account; net is absent when the bank did not report it. Totals cover every movement the filter selects, not just this page, and carry net only when every movement in the group reported one (otherwise netMissing counts the ones that did not). noHistoryFromBank lists the positions the bank reports no movements for at all, usually stocks and treasury bonds: their history is unknown, not zero. Pluggy reports no interest or amortization movements. Fully withdrawn positions are included. Unavailable connections are listed explicitly, and a cursor is returned when more movements remain.`;

export function registerListInvestmentTransactions(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "listInvestmentTransactions",
    { description: LIST_INVESTMENT_TRANSACTIONS_DESCRIPTION, inputSchema: listInvestmentTransactionsInput },
    async (input) => handleListInvestmentTransactions(deps, input),
  );
}

export async function handleListInvestmentTransactions(deps: ToolDeps, input: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const parsed = listInvestmentTransactionsInput.safeParse(input);
  if (!parsed.success) {
    return finishToolError(deps.log, startedAt, validationMessage(parsed.error), { outcome: "invalid-input" });
  }

  const log = deps.log.child({ tool: "listInvestmentTransactions" });
  log.info({}, "listInvestmentTransactions started");
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }

  const prepared = prepareQuery(deps.source.connections, parsed.data);
  if (!prepared.ok) {
    return finishToolError(log, startedAt, prepared.message, { outcome: prepared.outcome });
  }

  const { query } = prepared;
  const collected = await collectInvestmentHistory(deps.source.bank, query.selected, deps.source.toFailure);
  if (query.selected.length > 0 && collected.unavailable.length === query.selected.length) {
    return finishToolError(log, startedAt, "All selected connections were unavailable; no investment history could be collected.", {
      movements: 0,
      unavailable: collected.unavailable.length,
    });
  }

  return finishSuccess({ log, startedAt, limit: parsed.data.limit, query, collected });
}

function prepareQuery(connections: readonly string[], input: ListInput): PreparedQuery {
  const selected = selectConnections(connections, input.connectionId);
  if (selected === null) {
    return { ok: false, message: `Unknown connectionId: ${input.connectionId}. It is not configured.`, outcome: "invalid-connection" };
  }

  const filter = movementFilter(input);
  const cursorFilter: MovementCursorFilter = { connectionId: input.connectionId ?? null, ...filter };
  if (input.cursor === undefined) {
    return { ok: true, query: { selected, filter, cursorFilter, after: null } };
  }

  const decoded = decodeCursor(input.cursor, cursorFilter);
  if (!decoded.ok) {
    return { ok: false, message: `Invalid investment transaction cursor: ${decoded.message}.`, outcome: "invalid-cursor" };
  }
  return { ok: true, query: { selected, filter, cursorFilter, after: decoded.position } };
}

function movementFilter(input: ListInput): MovementFilter {
  return { from: input.from ?? null, to: input.to ?? null, type: input.type ?? null };
}

function finishSuccess({ log, startedAt, limit, query, collected }: SuccessContext): CallToolResult {
  const selected = filterMovements(flattenMovements(collected.positions), query.filter)
    .sort((left, right) => compareMovements(movementKey(left), movementKey(right)));
  const remaining = movementsAfter(selected, query.after);
  const rows = remaining.slice(0, limit);
  const hasMore = remaining.length > limit;
  const response = {
    movements: rows.map(formatMovement),
    totals: summarizeMovements(selected).map(formatTotal),
    totalMovements: selected.length,
    hasMore,
    nextCursor: nextCursorFor(rows, hasMore, query.cursorFilter),
    noHistoryFromBank: positionsWithoutHistory(collected.positions).map(formatNoHistory),
    unavailable: collected.unavailable,
  };
  log.info({
    durationMs: Date.now() - startedAt,
    outcome: "ok",
    movements: rows.length,
    totalMovements: selected.length,
    noHistory: response.noHistoryFromBank.length,
    unavailable: collected.unavailable.length,
    hasMore,
  }, "listInvestmentTransactions finished");
  return textResult(response);
}

function movementsAfter(movements: readonly PositionedMovement[], after: MovementCursorPosition | null): readonly PositionedMovement[] {
  if (after === null) {
    return movements;
  }
  return movements.filter((movement) => compareMovements(movementKey(movement), after) > 0);
}

/** `hasMore` means a full page was listed, so the page has a last row. */
function nextCursorFor(rows: readonly PositionedMovement[], hasMore: boolean, filter: MovementCursorFilter): string | null {
  if (!hasMore) {
    return null;
  }
  return encodeCursor(movementKey(rows.at(-1)!), filter);
}

function selectConnections(connections: readonly string[], connectionId: string | undefined): readonly string[] | null {
  if (connectionId === undefined) {
    return connections;
  }
  if (connections.includes(connectionId)) {
    return [connectionId];
  }
  return null;
}

function validationMessage(error: z.ZodError): string {
  const issues = error.issues.map((issue) => `${issue.path.join(".") || "input"} ${issue.message}`);
  return `Invalid investment transactions input: ${issues.join("; ")}.`;
}
