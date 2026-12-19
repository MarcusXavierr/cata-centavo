import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { Clock, Logger } from "../core/contracts.ts";
import { SERVER_INSTRUCTIONS } from "./instructions.ts";
import type { ToolDeps } from "./tools/result.ts";
import type { Source } from "./source.ts";
import { registerGetAccounts, registerGetBalanceByAccount } from "./tools/accounts.ts";
import { registerGetBalance } from "./tools/balance.ts";
import { registerGetBills, registerGetBillSummary } from "./tools/bills.ts";
import { registerDeleteCard, registerListCards, registerSaveCard, registerUpdateCard } from "./tools/cards.ts";
import { registerCompareSpending } from "./tools/compare-spending.ts";
import {
  registerDeleteClosingDay,
  registerListClosingDays,
  registerSetClosingDay,
} from "./tools/closing-days.ts";
import { registerListInstalmentPlans } from "./tools/instalment-plans.ts";
import { registerListRecurringPayments } from "./tools/recurring-payments.ts";
import { registerListSources } from "./tools/sources.ts";
import { registerPreviewSpendingGroup } from "./tools/preview-spending-group.ts";
import {
  registerDeleteSpendingGroup,
  registerListSpendingGroups,
  registerSaveSpendingGroup,
  registerUpdateSpendingGroup,
} from "./tools/spending-groups.ts";
import { registerGetSpendingGroupsStatus } from "./tools/spending-groups-status.ts";
import { registerGetTransactionDetails } from "./tools/transaction-details.ts";
import { registerSummarizeTransactions, registerListTransactions } from "./tools/transactions.ts";
import { registerGetInvestments } from "./tools/investments.ts";
import { registerGetLoans } from "./tools/loans.ts";
import { registerListInvestmentTransactions } from "./tools/investment-transactions.ts";
import { registerSetCategory, registerSetCounterpartyCategory } from "./tools/set-category.ts";

/** Creates the MCP server and registers its financial tools. */
export function createServer(options: {
  readonly source: Source;
  readonly version: string;
  readonly log: Logger;
}): McpServer {
  const server = new McpServer({ name: "cata-centavo", version: options.version }, { instructions: SERVER_INSTRUCTIONS });
  const deps = toolDeps(options);

  for (const register of REGISTRARS) {
    register(server, deps);
  }

  return server;
}

/** Every tool this server exposes. One list, so registering is not a place to forget one. */
const REGISTRARS: readonly ((server: McpServer, deps: ToolDeps) => void)[] = [
  registerGetAccounts,
  registerGetBalanceByAccount,
  registerGetBalance,
  registerSummarizeTransactions,
  registerListTransactions,
  registerCompareSpending,
  registerGetTransactionDetails,
  registerGetInvestments,
  registerGetLoans,
  registerListInvestmentTransactions,
  registerSetCategory,
  registerSetCounterpartyCategory,
  registerListClosingDays,
  registerSetClosingDay,
  registerDeleteClosingDay,
  registerGetBills,
  registerGetBillSummary,
  registerListInstalmentPlans,
  registerListRecurringPayments,
  registerListSources,
  registerPreviewSpendingGroup,
  registerSaveSpendingGroup,
  registerUpdateSpendingGroup,
  registerDeleteSpendingGroup,
  registerListSpendingGroups,
  registerGetSpendingGroupsStatus,
  registerSaveCard,
  registerUpdateCard,
  registerDeleteCard,
  registerListCards,
];

function toolDeps(options: { readonly source: Source; readonly log: Logger }): ToolDeps {
  const clock: Clock = { now: () => new Date() };
  if (!options.source.ok) {
    return { source: options.source, log: options.log, reader: null, writer: null, closingDays: null, spendingGroups: null, namedCards: null, clock };
  }
  return {
    source: options.source,
    log: options.log,
    reader: options.source.reader,
    writer: options.source.writer,
    closingDays: options.source.closingDays ?? null,
    spendingGroups: options.source.spendingGroups ?? null,
    namedCards: options.source.namedCards ?? null,
    clock,
  };
}
