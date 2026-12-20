import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { aggregate, GROUP_BY, type GroupBy } from "../../core/aggregate.ts";
import type { Account } from "../../core/account.ts";
import type { NamedCard } from "../../core/cards.ts";
import { todayIn } from "../../core/date.ts";

import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";
import { cardsByInput, loadCycles, readSpendingPeriod, type SpendingPeriod } from "./spending-period.ts";
import { MATCH_DESCRIPTION, MATCH_USE_WHEN } from "./match-input.ts";
import { resolveGroupFilter } from "./spending-group-reads.ts";
import { transactionFilterFields, validateRange, validationMessage } from "./transaction-input.ts";
import { knownCardsOf, messageOf, spendingGuards } from "./transaction-guards.ts";
import { formatResponse } from "./transactions-format.ts";

export { handleListTransactions, registerListTransactions, LIST_TRANSACTIONS_DESCRIPTION } from "./list-transactions.ts";

export const SUMMARIZE_TRANSACTIONS_DESCRIPTION = `Totals spending and income over a date range, grouped by category, subcategory, month, merchant, counterparty, account or card.

Use this tool when:
- You need to know how much was spent in a period, overall or in one category.
- You need to know how much went to one merchant or person, by passing \`search\` with part of the description or a CPF/CNPJ.
- You need month-by-month evolution, by passing \`groupBy: "month"\`.
- You need to know where the money goes or comes from, by passing \`groupBy: "merchant"\`, \`"counterparty"\` or \`"account"\`.
- You need spending by subcategory (delivery, ride-hailing, streaming), by passing \`groupBy: "subcategory"\`, which also lists the subcategory ids you can filter on.
- The user asks how much each card spent, such as their own card against an additional or virtual one, by passing \`groupBy: "card"\`.
- You need transaction ids to look at individual rows afterwards.
- You need to know how much is still uncategorized, by passing \`categories: ["none"]\`.
${MATCH_USE_WHEN}

Returns: \`spent\` and \`received\` as positive amounts, and one group per key (category by default) with its own \`spent\` and \`received\`, a signed total, a count and up to ten sample ids. Summing the groups' \`spent\` gives the top-level \`spent\`, so never add up rows yourself. Transfers between the user's own accounts and credit card bill payments stay in their group's total and count but are excluded from \`spent\` and \`received\`, because moving money between your own accounts is not spending. A bill payment is recognised by matching it to a connected card: a checking-account debit and a card credit of exactly the same amount, at most three days apart, are both left out whatever the filters, and a payment to a card that isn't connected still counts as spending, because it is the only record of that money. A card credit that the card's own bill lists as a payment (same amount, same day) is left out too, even when the paying account isn't connected; refunds and reversals still count as received. Money the user set aside is reported apart, as \`saved\` with \`deposited\`, \`withdrawn\` and \`net\` (deposited minus withdrawn): money put into or taken out of investments (category \`03000000\`) and savings pots. It is money the user kept, not spending or income, so never add it to \`spent\` or \`received\`. Interest and dividends (\`03060000\`) still count as \`received\`. \`saved\` appears at the top level and in each group, and is omitted when nothing was set aside. Months come in calendar order; merchants, counterparties and accounts come largest spending first. Merchants, counterparties and cards stop at the top 20, and the rest are summed into one last group labelled "Outros". \`groupBy: "card"\` gives one group per card: a card the user named (see \`listCards\`) is one group with \`card\` and \`cardType\` covering all its numbers, any other number is a group with \`accountId\` and \`lastFour\`, and the account holder's own card carries \`ownCard: true\`. Rows without a card number (bill payments, fees, checking-account rows) form one "sem cartão" group per account, so the groups still add up. To list one card's rows, filter with \`match\` on \`cardLastFour\` plus \`accountId\`, \`card\` or \`cardId\`. Rows without a CPF/CNPJ, which includes every card purchase, share one "Sem contraparte" counterparty group. Instalments dated in the future are reported separately as \`upcoming\`. \`categories\` accepts any category id: a group such as \`19000000\` (Transportation) matches everything under it, and a subcategory such as \`19010000\` (Taxi and ride-hailing) matches only that. With \`groupBy: "subcategory"\` each group is a subcategory, and the rows of a group that have no subcategory form one group per parent labelled "(sem subcategoria)", so the groups still add up. When you filter or group by a subcategory, \`withoutSubcategory\` lists, per parent group, how many rows and how much spending have no subcategory in the range. A subcategory total is then a lower bound, so say so. An empty list means nothing is missing. Credit card spending is counted by bill by default (\`cardsBy: "bill"\`): each bill counts in the month most of its days fall in, not in the month it is due, so the bill from 9 Nov to 8 Dec is November's. This only applies to ranges of whole calendar months; pass the full month (e.g. \`2026-12-01\` to \`2026-12-31\`) even when it is still in progress. Each card's bill window is listed under \`cards\`, and the bill still open is marked \`partial\` with \`closesOn\`. Pass \`cardsBy: "date"\` when the user asks literally about purchase dates, such as what was bought between the 1st and the 5th. \`dataThrough\` states the most recent date each connection has actually supplied, which can trail its last sync by weeks. If a connection's \`dataThrough\` ends before the period you asked about, or \`listSources\` reports it as stale, say so in the answer: that bank's days after \`dataThrough\` are missing from these totals. \`group\` takes the name of a saved spending group and uses its saved \`match\`, so it cannot be combined with \`match\`. With \`group\`, card purchases count by purchase date unless you pass \`cardsBy\`, so the total equals what \`getSpendingGroupsStatus\` reports for the group.

${MATCH_DESCRIPTION}`;

const summarizeTransactionsInput = transactionFilterFields.extend({
  groupBy: z.enum(GROUP_BY).optional(),
  cardsBy: cardsByInput,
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

  const grouped = resolveGroupFilter(deps.spendingGroups, knownCardsOf(deps.namedCards), parsed.data);
  if (!grouped.ok) {
    return finishToolError(deps.log, startedAt, grouped.message, { outcome: "invalid-input" });
  }

  const log = deps.log.child({ tool: "summarizeTransactions" });
  log.info({}, "summarizeTransactions started");
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }
  if (deps.reader === null) {
    return finishToolError(log, startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" });
  }

  return executeSummarizeTransactions({ deps, input: grouped.input, startedAt, log, reader: deps.reader });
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
    const guards = spendingGuards(log, startedAt, loaded, { match: input.match, cards: knownCardsOf(deps.namedCards) });
    if (!guards.ok) {
      return guards.result;
    }

    const today = todayIn(deps.clock);
    const namedCards = deps.namedCards?.list() ?? [];
    const period = await readPeriod({ reader, input, accounts: loaded.accounts, closingDays: deps.closingDays, today, namedCards });
    const response = formatResponse({
      result: aggregate(period.rows, today, groupByOf(input)),
      groupBy: groupByOf(input),
      range: input,
      currency: guards.currency,
      accounts: loaded.accounts,
      namedCards,
      dataThrough: reader.dataThrough(loaded.accounts.map((account) => account.id), today),
      period,
      gaps: period.gaps,
    });

    log.info({ durationMs: Date.now() - startedAt, outcome: "ok", rows: period.rows.length }, "summarizeTransactions finished");
    return textResult(response);
  } catch (error) {
    return finishToolError(log, startedAt, `Cannot read transactions: ${messageOf(error)}`, { outcome: "failure" });
  }
}

type ReadPeriodOptions = {
  readonly reader: NonNullable<ToolDeps["reader"]>;
  readonly input: SummarizeTransactionsInput;
  readonly accounts: readonly Account[];
  readonly closingDays: ToolDeps["closingDays"];
  readonly today: string;
  readonly namedCards: readonly NamedCard[];
};

/** The range's rows, with the cards' cached bills read first when bill mode can use them. */
async function readPeriod(options: ReadPeriodOptions): Promise<SpendingPeriod> {
  const { reader, input, accounts, closingDays, today, namedCards } = options;
  const cycles = loadCycles({ cardsBy: input.cardsBy, ranges: [input], input, accounts, reader, closingDays });
  return readSpendingPeriod({ reader, input, accounts, cycles, today, groupBy: input.groupBy, namedCards });
}

function groupByOf(input: SummarizeTransactionsInput): GroupBy {
  return input.groupBy ?? GROUP_BY.category;
}
