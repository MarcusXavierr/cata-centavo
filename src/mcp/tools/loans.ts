import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { LoanContract } from "../../core/loan.ts";
import { collectLoans, isSettled, sortLoans, summarizeLoans, type CollectedLoans } from "../../core/loans.ts";
import { prune, toDecimal } from "../format.ts";
import { configurationProblems, finishToolError, type ToolDeps } from "./result.ts";

const getLoansInput = z.object({
  connectionId: z.string().min(1).optional(),
  includeSettled: z.boolean().default(false),
});

type LoansInput = z.infer<typeof getLoansInput>;

export const GET_LOANS_DESCRIPTION = `Lists loan, financing and overdraft contracts across configured bank connections, with outstanding balances totalled by currency.

Use this tool when:
- You need to know how much is owed, on which contracts, and how much the next instalment is.
- You need the cost of credit (CET, effective rate) of a loan, or whether an overdraft is in use.

Returns: Contracts ordered by contract end date, with money as decimal strings in their own currency, plus totals of outstanding balances per currency. CET is an annual percent and is absent when the bank did not report it. The bank does not report when the next instalment falls due, so only the contract end date is given. Paid-off contracts appear only with includeSettled. Unavailable connections are listed explicitly.`;

export function registerGetLoans(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "getLoans",
    { description: GET_LOANS_DESCRIPTION, inputSchema: getLoansInput },
    async (input) => handleGetLoans(deps, input),
  );
}

export async function handleGetLoans(deps: ToolDeps, input: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const parsed = getLoansInput.safeParse(input);
  if (!parsed.success) {
    return finishToolError(deps.log, startedAt, validationMessage(parsed.error), { outcome: "invalid-input" });
  }

  const log = deps.log.child({ tool: "getLoans" });
  log.info({}, "getLoans started");
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }

  const selected = selectConnections(deps.source.connections, parsed.data.connectionId);
  if (selected === null) {
    return finishToolError(log, startedAt, `Unknown connectionId: ${parsed.data.connectionId}. It is not configured.`, {
      outcome: "invalid-connection",
    });
  }

  const collected = await collectLoans(deps.source.bank, selected, deps.source.toFailure);
  if (selected.length > 0 && collected.unavailable.length === selected.length) {
    return finishToolError(log, startedAt, "All selected connections were unavailable; no loan data could be collected.", {
      contracts: 0,
      unavailable: collected.unavailable.length,
    });
  }

  return finishSuccess(log, startedAt, parsed.data, collected);
}

function finishSuccess(log: ToolDeps["log"], startedAt: number, input: LoansInput, collected: CollectedLoans): CallToolResult {
  const visible = sortLoans(collected.contracts.filter((contract) => input.includeSettled || !isSettled(contract)));
  const response = {
    contracts: visible.map(formatContract),
    totals: summarizeLoans(visible).map(({ currency, outstandingCents }) => ({ currency, outstanding: toDecimal(outstandingCents) })),
    totalContracts: visible.length,
    unavailable: collected.unavailable,
  };
  log.info({
    durationMs: Date.now() - startedAt,
    outcome: "ok",
    contracts: visible.length,
    unavailable: collected.unavailable.length,
  }, "getLoans finished");
  return { content: [{ type: "text", text: JSON.stringify(response) }] };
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

function toNullableDecimal(cents: number | null): string | null {
  if (cents === null) {
    return null;
  }
  return toDecimal(cents);
}

/** Absence means the bank did not report the value; `prune` keeps a real `0`. */
function formatContract(contract: LoanContract): unknown {
  return prune({
    id: contract.id,
    connectionId: contract.connectionId,
    institution: contract.institution,
    product: contract.productName,
    productType: contract.productType,
    kind: contract.kind,
    currency: contract.currency,
    contractAmount: toDecimal(contract.contractAmountCents),
    outstanding: toNullableDecimal(contract.outstandingCents),
    nextInstalmentAmount: toNullableDecimal(contract.nextInstalmentAmountCents),
    contractDueDate: contract.contractDueDate,
    balanceUpdatedAt: contract.balanceUpdatedAt?.toISOString(),
    instalments: contract.instalments,
    cetAnnualPercent: contract.cetAnnualPercent,
    effectiveRate: contract.effectiveRate,
  });
}

function validationMessage(error: z.ZodError): string {
  return `Invalid loans input: ${error.issues.map((issue) => `${issue.path.join(".") || "input"} ${issue.message}`).join("; ")}.`;
}
