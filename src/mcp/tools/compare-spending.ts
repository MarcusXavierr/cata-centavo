import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { Account } from "../../core/account.ts";
import { GROUP_BY, type GroupBy } from "../../core/aggregate.ts";
import type { NamedCard } from "../../core/cards.ts";
import { compareSpending } from "../../core/compare-spending.ts";
import type { Logger } from "../../core/contracts.ts";
import { todayIn } from "../../core/date.ts";
import type { TransactionReader } from "../../core/transactions.ts";
import type { Source } from "../source.ts";
import { serializeComparison } from "./compare-spending-format.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { cardsByInput, loadCycles, readSpendingPeriod, type SpendingPeriod } from "./spending-period.ts";
import { knownCardsOf, messageOf, spendingGuards } from "./transaction-guards.ts";
import { MATCH_DESCRIPTION, MATCH_USE_WHEN } from "./match-input.ts";
import { resolveGroupFilter } from "./spending-group-reads.ts";
import { periodInput, transactionFilterFields, validationMessage } from "./transaction-input.ts";

export const COMPARE_SPENDING_DESCRIPTION = `Compares spending between two date ranges, group by group: how much went to each category, merchant, counterparty, month, account or card in each range, and the difference.

Use this tool when:
- The user asks why they spent more (or less) in one period than in another, such as this month against last month.
- The user asks whether spending on a category or a merchant went up, by passing \`categories\` or \`search\` with part of the description or a CPF/CNPJ.
- You need spending by subcategory (delivery, ride-hailing, streaming), by passing \`groupBy: "subcategory"\`, which also lists the subcategory ids you can filter on.
- The user asks which merchants or people are new this period, or which ones they stopped paying, by passing \`groupBy: "merchant"\` or \`"counterparty"\`.
${MATCH_USE_WHEN}

Returns: for each range its dates, how many days it covers (both ends included), what was spent and what was spent per day, so ranges of different length can be compared fairly. Then one group per key (category by default) with \`spentA\`, \`spentB\`, \`change\` (B minus A) and \`changePercent\` against A, largest change first in either direction. Only spending is compared: income, transfers between the user's own accounts and credit card bill payments are left out, the same rule \`summarizeTransactions\` uses for \`spent\`, and the figures match two \`summarizeTransactions\` calls with the same filters. A bill payment is one a connected card's credit matches (same amount, at most three days apart). A payment to a card that isn't connected still counts. A card credit the card's own bill lists as a payment is left out too. Each range also carries \`saved\` (\`deposited\`, \`withdrawn\`, \`net\`), the money set aside in investments and savings pots, which is not spending and is omitted when nothing was set aside. The groups and \`change\` compare spending only. A group that spent nothing in A has \`status: "new"\` and one that spent nothing in B has \`status: "gone"\`; neither carries a percent. Merchants, counterparties and cards stop at the top 20 by change, and the rest are summed into one last group labelled "Outros". \`groupBy: "card"\` compares card by card, with the same keys as \`summarizeTransactions\`: a named card's \`card\` and \`cardType\`, or else \`accountId\`, \`lastFour\` and \`ownCard\`. The groups' \`spentA\`, \`spentB\` and \`change\` add up to the top-level figures, so never subtract or match groups yourself. Instalments dated in the future are reported separately as \`upcoming\` in their range. \`categories\` accepts any category id: a group such as \`19000000\` (Transportation) matches everything under it, and a subcategory such as \`19010000\` (Taxi and ride-hailing) matches only that. With \`groupBy: "subcategory"\` each group is a subcategory, and the rows of a group that have no subcategory form one group per parent labelled "(sem subcategoria)", so the groups still add up. When you filter or group by a subcategory, \`withoutSubcategory\` sits inside each range and lists, per parent group, how many rows and how much spending have no subcategory in that range. A subcategory total is then a lower bound, so say so. An empty list means nothing is missing. Credit card spending is counted by bill by default (\`cardsBy: "bill"\`): each bill counts in the month most of its days fall in, not in the month it is due, so the bill from 9 Nov to 8 Dec is November's. This only applies to ranges of whole calendar months; pass the full month (e.g. \`2026-12-01\` to \`2026-12-31\`) even when it is still in progress. Each card's bill window is listed under \`cards\` in each period, and the bill still open is marked \`partial\` with \`closesOn\`. Pass \`cardsBy: "date"\` when the user asks literally about purchase dates, such as what was bought between the 1st and the 5th. \`dataThrough\` states the most recent date each connection has supplied: a range that includes the current month is only complete up to that date. If a connection's \`dataThrough\` ends inside a range, or \`listSources\` reports it as stale, say so in the answer: that bank's later days are missing from the comparison. \`group\` takes the name of a saved spending group and uses its saved \`match\`, so it cannot be combined with \`match\`. With \`group\`, card purchases count by purchase date unless you pass \`cardsBy\`, so the total equals what \`getSpendingGroupsStatus\` reports for the group.

${MATCH_DESCRIPTION}`;

const compareSpendingInput = transactionFilterFields.omit({ startDate: true, endDate: true }).extend({
  periodA: periodInput,
  periodB: periodInput,
  groupBy: z.enum(GROUP_BY).optional(),
  cardsBy: cardsByInput,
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
  const grouped = resolveGroupFilter(deps.spendingGroups, knownCardsOf(deps.namedCards), parsed.data);
  if (!grouped.ok) {
    return { ok: false, result: finishToolError(deps.log, startedAt, grouped.message, { tool: TOOL, outcome: "invalid-input" }) };
  }
  const log = deps.log.child({ tool: TOOL });
  log.info({}, `${TOOL} started`);
  if (!deps.source.ok) {
    return { ok: false, result: finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length }) };
  }
  if (deps.reader === null) {
    return { ok: false, result: finishToolError(log, startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" }) };
  }
  return { ok: true, input: grouped.input, source: deps.source, reader: deps.reader, log };
}

async function execute(deps: ToolDeps, prepared: Extract<Prepared, { ok: true }>, startedAt: number): Promise<CallToolResult> {
  const { input, source, reader, log } = prepared;
  const loaded = await reader.load(source.connections);
  const guards = spendingGuards(log, startedAt, loaded, { match: input.match, cards: knownCardsOf(deps.namedCards) });
  if (!guards.ok) {
    return guards.result;
  }

  const groupBy = input.groupBy ?? GROUP_BY.category;
  const today = todayIn(deps.clock);
  const namedCards = deps.namedCards?.list() ?? [];
  const periods = await readPeriods({ deps, prepared, accounts: loaded.accounts, today, groupBy, namedCards });
  const comparison = compareSpending({ ...periods, today, groupBy });
  const response = serializeComparison({
    comparison,
    counting: periods,
    groupBy,
    currency: guards.currency,
    accounts: loaded.accounts,
    namedCards,
    dataThrough: reader.dataThrough(loaded.accounts.map((account) => account.id), today),
    gaps: { periodA: periods.periodA.gaps, periodB: periods.periodB.gaps },
  });

  log.info({ durationMs: Date.now() - startedAt, outcome: "ok", rowsA: periods.periodA.rows.length, rowsB: periods.periodB.rows.length }, `${TOOL} finished`);
  return textResult(response);
}

type ReadPeriodsOptions = {
  readonly deps: ToolDeps;
  readonly prepared: Extract<Prepared, { ok: true }>;
  readonly accounts: readonly Account[];
  readonly today: string;
  readonly groupBy: GroupBy;
  readonly namedCards: readonly NamedCard[];
};

/**
 * Both periods through the reader `summarizeTransactions` uses, so each one
 * counts its cards exactly as a summary of the same range would. The card
 * bills are asked for once and shared.
 */
async function readPeriods(options: ReadPeriodsOptions): Promise<{ readonly periodA: SpendingPeriod; readonly periodB: SpendingPeriod }> {
  const { deps, prepared, accounts, today, groupBy, namedCards } = options;
  const { periodA, periodB, cardsBy, ...filters } = prepared.input;
  const cycles = loadCycles({ cardsBy, ranges: [periodA, periodB], input: filters, accounts, reader: prepared.reader, closingDays: deps.closingDays });
  const readPeriod = (period: CompareSpendingInput["periodA"]): SpendingPeriod => readSpendingPeriod({ reader: prepared.reader, input: { ...filters, ...period }, accounts, cycles, today, groupBy, namedCards });
  return { periodA: readPeriod(periodA), periodB: readPeriod(periodB) };
}
