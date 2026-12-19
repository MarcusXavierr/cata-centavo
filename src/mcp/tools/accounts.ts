import { randomUUID } from "node:crypto";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { collectAccounts } from "../../core/accounts.ts";
import { ACCOUNT_TYPES, type Account, type CreditDetails } from "../../core/account.ts";
import type { Bank, Logger } from "../../core/contracts.ts";
import { connectionHolders, type Holder } from "../../core/holder.ts";
import { toDecimal } from "../format.ts";
import type { Source } from "../source.ts";
import { configurationProblems, finishToolError, textResult, type ToolDeps } from "./result.ts";

const getBalanceByAccountInput = z.object({ accountId: z.string().min(1) });

export const GET_ACCOUNTS_DESCRIPTION = `Lists every account across the configured bank connections.

Use this tool when:
- You need an account map before inspecting one account or filtering financial activity.
- You need to see which configured connections could not provide account data.

Returns: Per-account figures in different units. A BANK account reports \`balance\`, the money available. A credit card reports \`usedCredit\`, how much of its limit is currently taken — this mixes the cycle in progress with instalments not yet charged, so it is not what the card owes this month and does not match the statement in a banking app. No tool here reports a card's statement amount. \`holder\` says whose the account is: \`person\` for a personal (PF) connection, \`company\` for a business (PJ) one, and a card takes its connection's. It is left out when the bank publishes no identity. Two connections to the same bank can share an institution and account names, so tell them apart by \`holder\`.`;

export const GET_BALANCE_BY_ACCOUNT_DESCRIPTION = `Gets the current figures and details for one account.

Use this tool when:
- You need one account's numbers and already have its ID from getAccounts.
- You need that account's credit limit and cycle dates.

Returns: For a BANK account, its balance. For a credit card, \`usedCredit\` — the portion of the limit currently taken, which is not the amount owed for the month. Also the currency, type, credit limit and cycle dates when applicable, when the connection last supplied data, and \`holder\` (\`person\` or \`company\`) as in getAccounts.`;

/** Registers the account map tool. */
export function registerGetAccounts(server: McpServer, deps: ToolDeps): void {
  server.registerTool("getAccounts", { description: GET_ACCOUNTS_DESCRIPTION }, async () => handleGetAccounts(deps));
}

/** Registers the single-account balance tool. */
export function registerGetBalanceByAccount(server: McpServer, deps: ToolDeps): void {
  server.registerTool(
    "getBalanceByAccount",
    { description: GET_BALANCE_BY_ACCOUNT_DESCRIPTION, inputSchema: getBalanceByAccountInput },
    async (input) => handleGetBalanceByAccount(deps, input),
  );
}

/** Lists accounts from every configured connection, retaining any unavailable connections. */
export async function handleGetAccounts(deps: ToolDeps): Promise<CallToolResult> {
  const startedAt = Date.now();
  const log = deps.log.child({ tool: "getAccounts", callId: randomUUID() });
  log.info({}, "getAccounts started");

  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }

  const [collected, holders] = await Promise.all([
    collectAccounts(deps.source.bank, deps.source.connections, deps.source.toFailure, deps.clock),
    connectionHolders(deps.source.bank, deps.source.connections, log),
  ]);
  for (const unavailable of collected.unavailable) {
    log.warn(
      {
        connectionId: unavailable.connectionId,
        kind: unavailable.kind,
        message: unavailable.message,
        accounts: collected.accounts.length,
        unavailable: collected.unavailable.length,
      },
      "Connection unavailable",
    );
  }

  if (collected.accounts.length === 0 && collected.unavailable.length > 0) {
    return finishToolError(log, startedAt, noAccountsMessage(collected.unavailable), {
      accounts: 0,
      unavailable: collected.unavailable.length,
    });
  }

  const response = {
    accounts: collected.accounts.map((account) => formatAccount(account, holders.get(account.connectionId) ?? null)),
    unavailable: collected.unavailable,
  };
  log.debug({ accounts: response.accounts }, "getAccounts returned account details");
  log.info(
    { durationMs: Date.now() - startedAt, outcome: "ok", accounts: response.accounts.length, unavailable: collected.unavailable.length },
    "getAccounts finished",
  );

  return textResult(response);
}

/** Gets the figures and details of one configured account. */
export async function handleGetBalanceByAccount(deps: ToolDeps, input: unknown): Promise<CallToolResult> {
  const startedAt = Date.now();
  const parsed = getBalanceByAccountInput.parse(input);
  const log = deps.log.child({ tool: "getBalanceByAccount", callId: randomUUID() });
  log.info({ accountId: parsed.accountId }, "getBalanceByAccount started");

  if (!deps.source.ok) {
    return finishToolError(log, startedAt, configurationProblems(deps.source.problems), { problems: deps.source.problems.length });
  }

  try {
    const account = await getConfiguredAccount(deps.source, parsed.accountId);
    if (account === null) {
      return finishToolError(log, startedAt, "Unknown account.", { accounts: 0 });
    }

    const response = formatAccount(account, await holderOfAccount(deps.source.bank, account, log));
    log.debug({ account: response }, "getBalanceByAccount returned account details");
    log.info(
      { durationMs: Date.now() - startedAt, outcome: "ok", accounts: 1 },
      "getBalanceByAccount finished",
    );

    return textResult(response);
  } catch (error) {
    log.info({ durationMs: Date.now() - startedAt, outcome: "crash" }, "getBalanceByAccount crashed");
    throw error;
  }
}

async function getConfiguredAccount(source: Extract<Source, { readonly ok: true }>, accountId: string): Promise<Account | null> {
  try {
    const account = await source.bank.getAccount(accountId);
    if (source.connections.includes(account.connectionId)) {
      return account;
    }
    return null;
  } catch (error) {
    if (source.toFailure(error).kind === "unknown-connection") return null;
    throw error;
  }
}

async function holderOfAccount(bank: Bank, account: Account, log: Logger): Promise<Holder | null> {
  const holders = await connectionHolders(bank, [account.connectionId], log);
  return holders.get(account.connectionId) ?? null;
}

function noAccountsMessage(unavailable: readonly { readonly connectionId: string; readonly kind: string; readonly message: string }[]): string {
  return `No accounts came back from any configured connection: ${unavailable
    .map(({ connectionId, kind, message }) => `${connectionId} (${kind}): ${message}`)
    .join("; ")}`;
}

function formatAccount(account: Account, holder: Holder | null): unknown {
  let amountField: { usedCredit: string } | { balance: string };
  if (account.type === ACCOUNT_TYPES.credit) {
    amountField = { usedCredit: toDecimal(account.amountCents) };
  } else {
    amountField = { balance: toDecimal(account.amountCents) };
  }

  return {
    id: account.id,
    connectionId: account.connectionId,
    holder,
    institution: account.institution,
    name: account.name,
    type: account.type,
    subtype: account.subtype,
    ...amountField,
    currency: account.currency,
    lastUpdatedAt: account.lastUpdatedAt?.toISOString() ?? null,
    credit: formatCredit(account.credit),
  };
}

function formatCredit(credit: CreditDetails | null): unknown {
  if (credit === null) return null;

  return {
    limit: decimalOrNull(credit.limitCents),
    availableLimit: decimalOrNull(credit.availableLimitCents),
    balanceCloseDate: isoOrNull(credit.balanceCloseDate),
    balanceDueDate: isoOrNull(credit.balanceDueDate),
    brand: credit.brand,
  };
}

function decimalOrNull(cents: number | null): string | null {
  if (cents === null) {
    return null;
  }
  return toDecimal(cents);
}

function isoOrNull(date: Date | null): string | null {
  return date?.toISOString() ?? null;
}
