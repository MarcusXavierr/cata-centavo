import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { DerivedTransaction } from "../../core/transaction.ts";
import { toDecimal } from "../format.ts";
import { subcategoryField } from "./category-format.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";

const getTransactionDetailsInput = z.object({
  ids: z.array(z.string().min(1)).min(1).max(20),
}).superRefine((input, context) => {
  if (new Set(input.ids).size !== input.ids.length) {
    context.addIssue({ code: "custom", path: ["ids"], message: "must not contain duplicates" });
  }
});

type GetTransactionDetailsInput = z.infer<typeof getTransactionDetailsInput>;

export const GET_TRANSACTION_DETAILS_DESCRIPTION = `Returns full details for a bounded set of transaction ids.

Use this tool when:
- You need the counterparty, payment, instalment or card metadata behind a transaction.
- You need to know which card made a purchase or which business is behind a charge.
- An aggregate sample id or a listed row identifies the transaction to inspect.

Returns: Our transaction fields with money as decimal strings. Each row carries \`subcategory\` (\`id\` plus \`label\` in Portuguese and English) when the category source gave something more specific than the group; the key is omitted when there is none. A card purchase carries \`card.lastFour\`, the last four digits of the card used. \`merchant\` (\`businessName\`, \`cnpj\`, \`cnae\`) appears when Pluggy identifies the business, and \`descriptionRaw\` only when the bank's raw text differs from \`description\`. Each of these is omitted when there is nothing to show. The request is capped at 20 ids, and unknown ids are reported as an error.`;

export function registerGetTransactionDetails(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "getTransactionDetails",
    { description: GET_TRANSACTION_DETAILS_DESCRIPTION, inputSchema: getTransactionDetailsInput },
    async (input) => handleGetTransactionDetails(deps, input),
  );
}

export async function handleGetTransactionDetails(deps: ToolDeps, input: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const parsed = getTransactionDetailsInput.safeParse(input);
  if (!parsed.success) {
    return finishToolError(deps.log, startedAt, validationMessage(parsed.error), { outcome: "invalid-input" });
  }
  const log = deps.log.child({ tool: "getTransactionDetails" });
  log.info({}, "getTransactionDetails started");
  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }
  if (deps.reader === null) {
    return finishToolError(log, startedAt, "Transaction reader is unavailable.", { outcome: "reader-unavailable" });
  }

  return executeDetails({ source: deps.source, input: parsed.data, startedAt, log, reader: deps.reader });
}

type ExecuteDetailsOptions = {
  readonly source: Extract<ToolDeps["source"], { readonly ok: true }>;
  readonly input: GetTransactionDetailsInput;
  readonly startedAt: number;
  readonly log: ToolDeps["log"];
  readonly reader: NonNullable<ToolDeps["reader"]>;
};

async function executeDetails(options: ExecuteDetailsOptions): Promise<CallToolResult> {
  const { source, input, startedAt, log, reader } = options;
  try {
    const loaded = await reader.load(source.connections);
    const unavailable = unavailableConnections(loaded.unavailable);
    if (unavailable !== null) {
      return finishToolError(log, startedAt, unavailable.message, unavailable.fields);
    }
    const rows = reader.byIds(input.ids);
    const missing = input.ids.filter((id) => !rows.some((row) => row.id === id));
    if (missing.length > 0) {
      return finishToolError(log, startedAt, `Unknown transaction id(s): ${missing.join(", ")}.`, { missing });
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    const transactions = input.ids.map((id) => formatDetail(rowForId(byId, id)));
    log.info({ durationMs: Date.now() - startedAt, outcome: "ok", rows: transactions.length }, "getTransactionDetails finished");
    return textResult({ transactions });
  } catch (error) {
    return finishToolError(log, startedAt, `Cannot read transaction details: ${messageOf(error)}`, { outcome: "failure" });
  }
}

function unavailableConnections(
  unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[],
): { readonly message: string; readonly fields: Readonly<Record<string, unknown>> } | null {
  if (unavailable.length === 0) {
    return null;
  }
  const connections = unavailable.map(({ connectionId }) => connectionId).join(", ");
  return {
    message: `Cannot read transaction details because these connections are unavailable: ${connections}.`,
    fields: { unavailable: unavailable.length },
  };
}

function rowForId(rows: ReadonlyMap<string, DerivedTransaction>, id: string): DerivedTransaction {
  const row = rows.get(id);
  if (row === undefined) {
    throw new Error(`transaction ${id} disappeared during detail lookup`);
  }
  return row;
}

function formatDetail(row: DerivedTransaction): unknown {
  return {
    id: row.id,
    accountId: row.accountId,
    accountType: row.accountType,
    accountSubtype: row.accountSubtype,
    date: row.localDate,
    occurredAt: row.occurredAt,
    description: row.description,
    descriptionNorm: row.descriptionNorm,
    descriptionRaw: rawDescription(row),
    amount: toDecimal(row.amountCents),
    currency: row.currency,
    original: formatOriginal(row),
    category: row.category,
    categorySrc: row.categorySrc,
    subcategory: subcategoryField(row.subcategory),
    categoryId: row.categoryId,
    counterparty: formatCounterparty(row),
    paymentMethod: row.paymentMethod,
    instalment: formatInstalment(row),
    purchaseDate: row.purchaseDate,
    mcc: row.mcc,
    billId: row.billId,
    card: formatCard(row),
    merchant: formatMerchant(row),
  };
}

/** The bank's raw text, only when it says something `description` does not (ADR-0021). */
function rawDescription(row: DerivedTransaction): string | null {
  if (row.descriptionRaw === row.description) {
    return null;
  }
  return row.descriptionRaw;
}

function formatCard(row: DerivedTransaction): { readonly lastFour: string } | undefined {
  if (row.cardLastFour === null) {
    return undefined;
  }
  return { lastFour: row.cardLastFour };
}

/** The null members are left for `prune()` to drop; the block itself goes only when all three are empty. */
function formatMerchant(row: DerivedTransaction): { readonly businessName: string | null; readonly cnpj: string | null; readonly cnae: string | null } | undefined {
  if (row.merchantBusinessName === null && row.merchantCnpj === null && row.merchantCnae === null) {
    return undefined;
  }
  return { businessName: row.merchantBusinessName, cnpj: row.merchantCnpj, cnae: row.merchantCnae };
}

function formatOriginal(row: DerivedTransaction): { readonly amount: string; readonly currency: string } | undefined {
  if (row.originalAmountCents === null || row.originalCurrency === null) {
    return undefined;
  }
  return { amount: toDecimal(row.originalAmountCents), currency: row.originalCurrency };
}

function formatCounterparty(row: DerivedTransaction): { readonly document?: string; readonly name?: string } | undefined {
  if (row.document === null && row.counterpartyName === null) {
    return undefined;
  }
  const details: { document?: string; name?: string } = {};
  if (row.document !== null) {
    details.document = row.document;
  }
  if (row.counterpartyName !== null) {
    details.name = row.counterpartyName;
  }
  return details;
}

function formatInstalment(row: DerivedTransaction): { readonly number?: number; readonly total?: number } | undefined {
  if (row.instalmentNumber === null && row.instalmentTotal === null) {
    return undefined;
  }
  const details: { number?: number; total?: number } = {};
  if (row.instalmentNumber !== null) {
    details.number = row.instalmentNumber;
  }
  if (row.instalmentTotal !== null) {
    details.total = row.instalmentTotal;
  }
  return details;
}

function validationMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) {
    return "Invalid transaction ids.";
  }
  return `Invalid transaction ids: ${issue.path.join(".") || "input"} ${issue.message}.`;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
