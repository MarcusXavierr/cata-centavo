import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { Account } from "../../core/account.ts";
import type { Logger } from "../../core/contracts.ts";
import { todayIn } from "../../core/date.ts";
import { detectRecurringPayments } from "../../core/recurring-payments.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import type { Source } from "../source.ts";
import { connectionsToLoad, unavailableNotice } from "./connections.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { serializeResponse } from "./recurring-payments-format.ts";

export const LIST_RECURRING_PAYMENTS_DESCRIPTION = `Lists subscriptions, fixed bills and recurring income detected in the cached transactions.

Use this tool when:
- The user asks which subscriptions or fixed bills they pay, or what income arrives regularly.
- The user asks whether a recurring charge went up.
- You need the expected date of the next charge before judging upcoming spending.

Returns: \`debits\` and \`credits\`, one entry per recurrence with its name, cadence (weekly, monthly or yearly), typical and latest amount, the previous amount when the price changed, the last and next expected date, how many times it occurred and up to 24 transaction ids. Only charges that repeat at the same exact amount count, so bills that vary month to month are not listed. Instalment purchases and transfers between the user's own accounts are excluded; an annual fee billed as a never-ending instalment counter is included. Active recurrences only unless includeInactive is set. \`dataThrough\` states how recent each connection's data is; if a connection is unavailable, the others are still listed with a notice.`;

const listRecurringPaymentsSchema = z.object({
  accountId: z.string().min(1).optional(),
  connectionId: z.string().min(1).optional(),
  includeInactive: z.boolean().default(false),
});

type ListRecurringPaymentsInput = z.infer<typeof listRecurringPaymentsSchema>;

type ReadySource = Extract<Source, { readonly ok: true }>;

/** The parsed input and the narrowed dependencies every later step needs. */
type Prepared =
  | {
      readonly ok: true;
      readonly input: ListRecurringPaymentsInput;
      readonly source: ReadySource;
      readonly reader: TransactionReader;
    }
  | { readonly ok: false; readonly result: CallToolResult };

type AccountSelection =
  | { readonly ok: true; readonly accountIds: readonly string[] }
  | { readonly ok: false; readonly result: CallToolResult };

const TOOL = "listRecurringPayments";

/** The whole cache: an annual charge needs more than a year of history to show up at all. */
const EARLIEST_DATE = "0001-01-01";

export function registerListRecurringPayments(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    TOOL,
    { description: LIST_RECURRING_PAYMENTS_DESCRIPTION, inputSchema: listRecurringPaymentsSchema },
    async (input) => handleListRecurringPayments(deps, input),
  );
}

export async function handleListRecurringPayments(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const prepared = prepare(deps, rawInput, startedAt);
  if (!prepared.ok) {
    return prepared.result;
  }

  const { input, source, reader } = prepared;
  const connectionIds = connectionsToLoad(source, input.connectionId);
  const loaded = await reader.load(connectionIds);
  const selection = selectAccounts(loaded.accounts, input.accountId, deps.log, startedAt);
  if (!selection.ok) {
    return selection.result;
  }

  const today = todayIn(deps.clock);
  const { accountIds } = selection;
  const dataThrough = reader.dataThrough(accountIds, today);
  const rows = reader.query({ accountIds, from: EARLIEST_DATE, to: today });
  return textResult(serializeResponse({
    detection: detectRecurringPayments({ rows, dataThrough }),
    includeInactive: input.includeInactive,
    dataThrough,
    unavailable: loaded.unavailable,
    notice: unavailableNotice(loaded.unavailable, input.connectionId, connectionIds),
  }));
}

/** Parse the input and narrow the dependencies the handler cannot work without. */
function prepare(deps: ToolDeps, rawInput: unknown, startedAt: number): Prepared {
  const parsed = listRecurringPaymentsSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, result: finishToolError(deps.log, startedAt, parsed.error.message, { tool: TOOL }) };
  }
  const source = deps.source;
  if (!source.ok) {
    return {
      ok: false,
      result: finishToolError(deps.log, startedAt, configurationProblems(source.problems), { tool: TOOL }),
    };
  }
  const reader = deps.reader;
  if (reader === null) {
    return {
      ok: false,
      result: finishToolError(deps.log, startedAt, "Transaction reader is unavailable.", { tool: TOOL }),
    };
  }
  return { ok: true, input: parsed.data, source, reader };
}

/** Any account type. A named `accountId` that was not loaded is a caller mistake worth reporting. */
function selectAccounts(
  accounts: readonly Account[],
  accountId: string | undefined,
  log: Logger,
  startedAt: number,
): AccountSelection {
  if (accountId === undefined) {
    return { ok: true, accountIds: accounts.map(({ id }) => id) };
  }
  if (!accounts.some(({ id }) => id === accountId)) {
    return {
      ok: false,
      result: finishToolError(log, startedAt, `Unknown account ${accountId}: not found.`, { tool: TOOL, accountId }),
    };
  }
  return { ok: true, accountIds: [accountId] };
}
