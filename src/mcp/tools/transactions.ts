import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { aggregate, GROUP_BY, type Aggregate, type GroupBy } from "../../core/aggregate.ts";
import type { Account } from "../../core/account.ts";
import { todayIn } from "../../core/date.ts";

import type { Source } from "../source.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { toTransactionFilter, transactionFilterFields, validateRange, validationMessage } from "./transaction-input.ts";
import { formatResponse } from "./transactions-format.ts";

export { handleListTransactions, registerListTransactions, LIST_TRANSACTIONS_DESCRIPTION } from "./list-transactions.ts";

export const SUMMARIZE_TRANSACTIONS_DESCRIPTION = `Totals spending and income over a date range, grouped by category, month, merchant, counterparty or account.

Use this tool when:
- You need to know how much was spent in a period, overall or in one category.
- You need to know how much went to one merchant or person, by passing \`search\` with part of the description or a CPF/CNPJ.
- You need month-by-month evolution, by passing \`groupBy: "month"\`.
- You need to know where the money goes or comes from, by passing \`groupBy: "merchant"\`, \`"counterparty"\` or \`"account"\`.
- You need transaction ids to look at individual rows afterwards.
- You need to know how much is still uncategorized, by passing \`categories: ["none"]\`.

Returns: \`spent\` and \`received\` as positive amounts, and one group per key (category by default) with its own \`spent\` and \`received\`, a signed total, a count and up to ten sample ids. Summing the groups' \`spent\` gives the top-level \`spent\`, so never add up rows yourself. Transfers between the user's own accounts and credit card bill payments stay in their group's total and count but are excluded from \`spent\` and \`received\`, because moving money between your own accounts is not spending. Months come in calendar order; merchants, counterparties and accounts come largest spending first. Merchants and counterparties stop at the top 20, and the rest are summed into one last group labelled "Outros". Rows without a CPF/CNPJ, which includes every card purchase, share one "Sem contraparte" counterparty group. Instalments dated in the future are reported separately as \`upcoming\`. \`dataThrough\` states the most recent date each connection has actually supplied, which can trail its last sync by weeks.`;

const summarizeTransactionsInput = transactionFilterFields.extend({
  groupBy: z.enum(GROUP_BY).optional(),
}).superRefine(validateRange);

type SummarizeTransactionsInput = z.infer<typeof summarizeTransactionsInput>;

export function registerSummarizeTransactions(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "summarizeTransactions",
    { description: SUMMARIZE_TRANSACTIONS_DESCRIPTION, inputSchema: summarizeTransactionsInput },
    async (input) => handleSummarizeTransactions(deps, input),
  );
}

export async function handleSummarizeTransactions(deps: ToolDeps, input: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const parsed = summarizeTransactionsInput.safeParse(input);
  if (!parsed.success) {
    return finishToolError(deps.log, startedAt, validationMessage(parsed.error), { outcome: "invalid-input" });
  }

  const log = deps.log.child({ tool: "summarizeTransactions" });
  log.info({}, "summarizeTransactions started");
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }
  if (deps.reader === null) {
    return finishToolError(log, startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" });
  }

  return executeSummarizeTransactions({ deps, input: parsed.data, startedAt, log, reader: deps.reader });
}

type ExecuteOptions = {
  readonly deps: ToolDeps;
  readonly input: SummarizeTransactionsInput;
  readonly startedAt: number;
  readonly log: ToolDeps["log"];
  readonly reader: NonNullable<ToolDeps["reader"]>;
};

async function executeSummarizeTransactions(options: ExecuteOptions): Promise<CallToolResult> {
  const { deps, input, startedAt, log, reader } = options;
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }

  try {
    const loaded = await reader.load(deps.source.connections);
    const unavailable = unavailableRefusal(loaded.unavailable);
    if (unavailable !== null) {
      return finishToolError(log, startedAt, unavailable.message, unavailable.fields);
    }

    const currency = oneCurrency(loaded.accounts);
    if (currency === null) {
      return currencyError(log, startedAt, loaded.accounts);
    }

    const aggregateResult = readAggregate({ source: deps.source, reader, input, accounts: loaded.accounts, clock: deps.clock });
    const response = formatResponse({
      result: aggregateResult.result,
      groupBy: groupByOf(input),
      range: input,
      currency,
      accounts: loaded.accounts,
      dataThrough: reader.dataThrough(loaded.accounts.map((account) => account.id), aggregateResult.today),
    });

    log.info({ durationMs: Date.now() - startedAt, outcome: "ok", rows: aggregateResult.rows }, "summarizeTransactions finished");
    return textResult(response);
  } catch (error) {
    return finishToolError(log, startedAt, `Cannot read transactions: ${messageOf(error)}`, { outcome: "failure" });
  }
}

function oneCurrency(accounts: readonly Account[]): string | null {
  const currencies = currenciesIn(accounts);
  if (currencies.length !== 1) {
    return null;
  }
  const currency = currencies[0];
  if (currency === undefined) {
    return null;
  }
  return currency;
}

function currenciesIn(accounts: readonly Account[]): readonly string[] {
  return [...new Set(accounts.map((account) => account.currency))].sort();
}

function currencyError(log: ToolDeps["log"], startedAt: number, accounts: readonly Account[]): CallToolResult {
  const currencies = currenciesIn(accounts);
  return finishToolError(log, startedAt, `Cannot consolidate transactions across currencies: ${currencies.join(", ")}.`, { currencies });
}

function unavailableRefusal(
  unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[],
): { readonly message: string; readonly fields: Readonly<Record<string, unknown>> } | null {
  if (unavailable.length === 0) {
    return null;
  }
  return {
    message: `Cannot read transactions because ${unavailable
      .map(({ connectionId, kind, message }) => `${connectionId} (${kind}): ${message}`)
      .join("; ")}`,
    fields: { unavailable: unavailable.length },
  };
}

type AggregateOptions = {
  readonly source: Extract<Source, { readonly ok: true }>;
  readonly reader: NonNullable<ToolDeps["reader"]>;
  readonly input: SummarizeTransactionsInput;
  readonly accounts: readonly Account[];
  readonly clock: ToolDeps["clock"];
};

type AggregateResult = {
  readonly result: Aggregate;
  readonly rows: number;
  readonly today: string;
};

function readAggregate(options: AggregateOptions): AggregateResult {
  const filter = toTransactionFilter(options.input, options.accounts);
  const rows = options.reader.query(filter);
  const today = todayIn(options.clock);
  return { result: aggregate(rows, today, groupByOf(options.input)), rows: rows.length, today };
}

function groupByOf(input: SummarizeTransactionsInput): GroupBy {
  return input.groupBy ?? GROUP_BY.category;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
