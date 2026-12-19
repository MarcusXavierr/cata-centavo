import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { Account } from "../../core/account.ts";
import { aggregate, GROUP_BY } from "../../core/aggregate.ts";
import { previewMonths, type PreviewMonth } from "../../core/calendar.ts";
import type { Logger } from "../../core/contracts.ts";
import { todayIn } from "../../core/date.ts";
import { previewDiagnostics, type MatchDiagnostics } from "../../core/match-preview.ts";
import { conditionLayout, normalizeMatch } from "../../core/transaction-match.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import type { Source } from "../source.ts";
import { MATCH_DESCRIPTION, matchInput } from "./match-input.ts";
import { formatPreview, type PreviewMonthTotal } from "./preview-spending-group-format.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { CARDS_BY, cardsByInput, loadCycles, readSpendingPeriod, withBillPayments } from "./spending-period.ts";
import { knownCardsOf, messageOf, spendingGuards } from "./transaction-guards.ts";
import { toTransactionFilter, validationMessage } from "./transaction-input.ts";

export const PREVIEW_SPENDING_GROUP_DESCRIPTION = `Shows what a \`match\` catches month by month, which rule caught what, and the rows it leaves out, before you rely on it or save it.

Use this tool when:
- You are about to answer a question with a \`match\` you built (delivery, the car, Uber and 99) and want to check that it catches what it should and nothing else.
- You are about to save a \`match\` as a spending group.

Returns: the 6 full months before the current one plus the current one, marked \`partial\`, each with the same fields \`summarizeTransactions\` returns for that month with \`groupBy: "month"\`. Card purchases count by purchase date by default (\`cardsBy: "date"\`), unlike \`summarizeTransactions\`, which counts them by bill; pass \`cardsBy: "bill"\` to compare with a default summary. Then \`rules\`, how many rows each rule caught and what they spent (a row two rules catch counts under both); \`excludes\`, what each \`exclude\` rule removed; \`topCounterparties\`, the 10 largest by spending, by CPF/CNPJ when the row has one and by description otherwise; and \`nearMisses\`: \`excluded\` holds rows a rule caught that an exclude then removed, with the excludes that did it, and \`partial\` holds rows that met some but not all conditions of a rule with two or more, with the conditions they missed. Each block has a count, a total and up to 20 rows, largest first. Rules, excludes, counterparties and near misses are counted by purchase date over the whole window, whatever \`cardsBy\` says. Never add the months up yourself.

${MATCH_DESCRIPTION}`;

const previewSpendingGroupInput = z.object({
  match: matchInput,
  cardsBy: cardsByInput,
});

type PreviewInput = z.infer<typeof previewSpendingGroupInput>;

type Prepared =
  | {
      readonly ok: true;
      readonly input: PreviewInput;
      readonly source: Extract<Source, { readonly ok: true }>;
      readonly reader: TransactionReader;
      readonly log: Logger;
    }
  | { readonly ok: false; readonly result: CallToolResult };

const TOOL = "previewSpendingGroup";

export function registerPreviewSpendingGroup(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    TOOL,
    { description: PREVIEW_SPENDING_GROUP_DESCRIPTION, inputSchema: previewSpendingGroupInput },
    async (input) => handlePreviewSpendingGroup(deps, input),
  );
}

export async function handlePreviewSpendingGroup(deps: ToolDeps, rawInput: unknown): Promise<CallToolResult> {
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
  const parsed = previewSpendingGroupInput.safeParse(rawInput);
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
  const { input, reader, log } = prepared;
  const loaded = await reader.load(prepared.source.connections);
  const guards = spendingGuards(log, startedAt, loaded, { match: input.match, cards: knownCardsOf(deps.namedCards) });
  if (!guards.ok) {
    return guards.result;
  }

  const today = todayIn(deps.clock);
  const months = previewMonths(today);
  const cardsBy = input.cardsBy ?? CARDS_BY.date;
  const response = formatPreview({
    months: await readMonths({ deps, prepared, accounts: loaded.accounts, months, today }),
    diagnostics: readDiagnostics(prepared, loaded.accounts, months, today),
    cardsBy,
    currency: guards.currency,
    accounts: loaded.accounts,
    dataThrough: reader.dataThrough(loaded.accounts.map((account) => account.id), today),
  });

  log.info({ durationMs: Date.now() - startedAt, outcome: "ok" }, `${TOOL} finished`);
  return textResult(response);
}

type ReadMonthsOptions = {
  readonly deps: ToolDeps;
  readonly prepared: Extract<Prepared, { ok: true }>;
  readonly accounts: readonly Account[];
  readonly months: readonly PreviewMonth[];
  readonly today: string;
};

/**
 * Each month read on its own through the reader `summarizeTransactions` uses,
 * so every month is, by construction, the summary of that month (ADR-0016).
 * The card bills are asked for once and shared.
 */
async function readMonths(options: ReadMonthsOptions): Promise<readonly PreviewMonthTotal[]> {
  const { deps, prepared, accounts, months, today } = options;
  const cardsBy = prepared.input.cardsBy ?? CARDS_BY.date;
  const cycles = await loadCycles({ cardsBy, ranges: months, input: {}, accounts, bank: prepared.source.bank, closingDays: deps.closingDays });
  return months.map((month) => {
    const period = readSpendingPeriod({ reader: prepared.reader, input: { startDate: month.startDate, endDate: month.endDate, match: prepared.input.match }, accounts, cycles, today });
    const group = aggregate(period.rows, today, GROUP_BY.month).groups.find((candidate) => candidate.kind === "keyed" && candidate.key === month.month);
    return { ...month, group };
  });
}

/**
 * Rule hits and near misses, by purchase date over the whole window. The rows
 * get the same bill-payment stamp the monthly totals do, so a payment the
 * months leave out is not spending here either (ADR-0018).
 */
function readDiagnostics(prepared: Extract<Prepared, { ok: true }>, accounts: readonly Account[], months: readonly PreviewMonth[], today: string): MatchDiagnostics {
  const match = normalizeMatch(prepared.input.match);
  const window = { startDate: months[0]?.startDate ?? today, endDate: months.at(-1)?.endDate ?? today };
  const flagged = prepared.reader.flagMatch(toTransactionFilter(window, accounts), match);
  const rows = withBillPayments({ reader: prepared.reader, accounts, rows: flagged.map(({ row }) => row), today });
  return previewDiagnostics({ flagged: flagged.map((entry, index) => ({ ...entry, row: rows[index] ?? entry.row })), layout: conditionLayout(match), today });
}
