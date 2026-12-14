import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { Account } from "../../core/account.ts";
import { GROUP_BY } from "../../core/aggregate.ts";
import { compareSpending, type ComparePeriod } from "../../core/compare-spending.ts";
import type { Logger } from "../../core/contracts.ts";
import { todayIn } from "../../core/date.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import type { Source } from "../source.ts";
import { serializeComparison } from "./compare-spending-format.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { currencyError, messageOf, oneCurrency, unavailableRefusal } from "./transaction-guards.ts";
import { periodInput, toTransactionFilter, transactionFilterFields, validationMessage } from "./transaction-input.ts";

export const COMPARE_SPENDING_DESCRIPTION = `Compares spending between two date ranges, group by group: how much went to each category, merchant, counterparty, month or account in each range, and the difference.

Use this tool when:
- The user asks why they spent more (or less) in one period than in another, such as this month against last month.
- The user asks whether spending on a category or a merchant went up, by passing \`categories\` or \`search\` with part of the description or a CPF/CNPJ.
- The user asks which merchants or people are new this period, or which ones they stopped paying, by passing \`groupBy: "merchant"\` or \`"counterparty"\`.

Returns: for each range its dates, how many days it covers (both ends included), what was spent and what was spent per day, so ranges of different length can be compared fairly. Then one group per key (category by default) with \`spentA\`, \`spentB\`, \`change\` (B minus A) and \`changePercent\` against A, largest change first in either direction. Only spending is compared: income, transfers between the user's own accounts and credit card bill payments are left out, the same rule \`summarizeTransactions\` uses for \`spent\`, and the figures match two \`summarizeTransactions\` calls with the same filters. A group that spent nothing in A has \`status: "new"\` and one that spent nothing in B has \`status: "gone"\`; neither carries a percent. Merchants and counterparties stop at the top 20 by change, and the rest are summed into one last group labelled "Outros". The groups' \`spentA\`, \`spentB\` and \`change\` add up to the top-level figures, so never subtract or match groups yourself. Instalments dated in the future are reported separately as \`upcoming\` in their range. \`dataThrough\` states the most recent date each connection has supplied: a range that includes the current month is only complete up to that date.`;

const compareSpendingInput = transactionFilterFields.omit({ startDate: true, endDate: true }).extend({
  periodA: periodInput,
  periodB: periodInput,
  groupBy: z.enum(GROUP_BY).optional(),
});

type CompareSpendingInput = z.infer<typeof compareSpendingInput>;

type Prepared =
  | {
      readonly ok: true;
      readonly input: CompareSpendingInput;
      readonly source: Extract<Source, { readonly ok: true }>;
      readonly reader: TransactionReader;
      readonly log: Logger;
    }
  | { readonly ok: false; readonly result: CallToolResult };

const TOOL = "compareSpending";

export function registerCompareSpending(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    TOOL,
    { description: COMPARE_SPENDING_DESCRIPTION, inputSchema: compareSpendingInput },
    async (input) => handleCompareSpending(deps, input),
  );
}

export async function handleCompareSpending(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const prepared = prepare(deps, rawInput, startedAt);
  if (!prepared.ok) {
    return prepared.result;
  }
  try {
    return await execute(deps, prepared, startedAt);
  } catch (error) {
    return finishToolError(prepared.log, startedAt, `Cannot read transactions: ${messageOf(error)}`, { outcome: "failure" });
  }
}

/** Parse the input and narrow the dependencies the handler cannot work without. */
function prepare(deps: ToolDeps, rawInput: unknown, startedAt: number): Prepared {
  const parsed = compareSpendingInput.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, result: finishToolError(deps.log, startedAt, validationMessage(parsed.error), { tool: TOOL, outcome: "invalid-input" }) };
  }
  const log = deps.log.child({ tool: TOOL });
  log.info({}, `${TOOL} started`);
  if (!deps.source.ok) {
    return { ok: false, result: finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length }) };
  }
  if (deps.reader === null) {
    return { ok: false, result: finishToolError(log, startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" }) };
  }
  return { ok: true, input: parsed.data, source: deps.source, reader: deps.reader, log };
}

async function execute(deps: ToolDeps, prepared: Extract<Prepared, { ok: true }>, startedAt: number): Promise<CallToolResult> {
  const { input, source, reader, log } = prepared;
  const loaded = await reader.load(source.connections);
  const unavailable = unavailableRefusal(loaded.unavailable);
  if (unavailable !== null) {
    return finishToolError(log, startedAt, unavailable.message, unavailable.fields);
  }
  const currency = oneCurrency(loaded.accounts);
  if (currency === null) {
    return currencyError(log, startedAt, loaded.accounts);
  }

  const { periodA, periodB, groupBy = GROUP_BY.category, ...filters } = input;
  const read = (period: CompareSpendingInput["periodA"]): ComparePeriod => readPeriod(reader, { ...filters, ...period }, loaded.accounts);
  const today = todayIn(deps.clock);
  const periods = { periodA: read(periodA), periodB: read(periodB) };
  const comparison = compareSpending({ ...periods, today, groupBy });
  const response = serializeComparison({
    comparison,
    groupBy,
    currency,
    accounts: loaded.accounts,
    dataThrough: reader.dataThrough(loaded.accounts.map((account) => account.id), today),
  });

  log.info({ durationMs: Date.now() - startedAt, outcome: "ok", rowsA: periods.periodA.rows.length, rowsB: periods.periodB.rows.length }, `${TOOL} finished`);
  return textResult(response);
}

/** One period's rows, asked for with exactly the filter `summarizeTransactions` would build for the same range. */
function readPeriod(reader: TransactionReader, input: Parameters<typeof toTransactionFilter>[0], accounts: readonly Account[]): ComparePeriod {
  return { startDate: input.startDate, endDate: input.endDate, rows: reader.query(toTransactionFilter(input, accounts)) };
}
