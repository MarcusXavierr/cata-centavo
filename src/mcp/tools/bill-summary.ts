import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Account } from "../../core/account.ts";
import { identifyOpenCycle } from "../../core/bill.ts";
import type { ClosingDayStore, Logger } from "../../core/contracts.ts";
import { localDayOf, todayIn } from "../../core/date.ts";
import type { DerivedTransaction } from "../../core/transaction.ts";
import type { LoadResult, TransactionReader } from "../../core/transactions.ts";
import { formatCycle, formatDerivedFigures, formatSummaryBase } from "./bill-summary-format.ts";
import { finishToolError, textResult, type ToolDeps } from "./result.ts";

export type BillSummaryExecution = {
  readonly deps: ToolDeps;
  readonly reader: TransactionReader;
  readonly account: Account;
  readonly startedAt: number;
};

/** Refreshes the card's connection, then reports whatever the cache can support. */
export async function executeBillSummary(options: BillSummaryExecution): Promise<CallToolResult> {
  const { deps, reader, account: resolvedAccount, startedAt } = options;
  const loaded = await reader.load([resolvedAccount.connectionId]);
  const refusal = refuseUnavailable({ loaded, account: resolvedAccount, tool: "getBillSummary", log: deps.log, startedAt });
  if (refusal !== null) {
    return refusal;
  }

  const account = loaded.accounts.find(({ id }) => id === resolvedAccount.id) ?? resolvedAccount;
  return summarizeCachedCard({ deps, reader, account });
}

type CachedCardSummary = {
  readonly deps: ToolDeps;
  readonly reader: TransactionReader;
  readonly account: Account;
};

function summarizeCachedCard(options: CachedCardSummary): CallToolResult {
  const { deps, reader, account } = options;
  const rows = reader.cardRows(account.id);
  const base = formatSummaryBase(account);
  if (rows.length === 0) {
    return textResult({
      ...base,
      message: "This card has never been synced, or its latest sync returned no cached transactions.",
    });
  }

  const today = todayIn(deps.clock);
  const dataThrough = reader.dataThrough([account.id], today).get(account.connectionId);
  if (dataThrough === undefined) {
    return textResult({
      ...base,
      message: "No cached transaction date is available through today, so bill figures were omitted.",
    });
  }

  return summarizeDatedCard({ deps, reader, account, rows, base, today, dataThrough });
}

type DatedCardSummary = {
  readonly deps: ToolDeps;
  readonly reader: Pick<TransactionReader, "bills">;
  readonly account: Account;
  readonly rows: readonly DerivedTransaction[];
  readonly base: Readonly<Record<string, unknown>>;
  readonly today: string;
  readonly dataThrough: string;
};

function summarizeDatedCard(options: DatedCardSummary): CallToolResult {
  const { deps, reader, account, rows, base, today, dataThrough } = options;
  const bills = reader.bills(account.id) ?? [];
  const storedDay = storedClosingDay(deps.closingDays, account.id);
  const balanceDueDate = dateOnly(account.credit?.balanceDueDate ?? null);
  const openCycle = identifyOpenCycle(bills, storedDay, balanceDueDate, today);
  const freshness = {
    dataThrough,
    staleDays: staleDays(account.lastUpdatedAt, dataThrough),
  };
  if (openCycle === null) {
    return textResult({
      ...base,
      ...freshness,
      message: "The open cycle cannot be identified. Use setClosingDay for this card.",
    });
  }

  return textResult({
    ...base,
    cycle: formatCycle(openCycle, bills, account, storedDay),
    ...formatDerivedFigures({ account, rows, bills, openCycle, today }),
    ...freshness,
  });
}

function storedClosingDay(store: ClosingDayStore | null | undefined, accountId: string): number | null {
  if (store === null || store === undefined) {
    return null;
  }
  return store.list().find((entry) => entry.accountId === accountId)?.day ?? null;
}

export type UnavailableRefusal = {
  readonly loaded: LoadResult;
  readonly account: Account;
  readonly tool: string;
  readonly log: Logger;
  readonly startedAt: number;
};

/**
 * The refusal when the card's connection could not be refreshed, or `null`
 * when it was. Only the failures the model can act on become readable
 * content. Anything else throws, because a protocol error is the channel a
 * human reads.
 */
export function refuseUnavailable(options: UnavailableRefusal): CallToolResult | null {
  const { loaded, account, tool, log, startedAt } = options;
  const unavailable = loaded.unavailable.find((candidate) => candidate.connectionId === account.connectionId);
  if (unavailable === undefined) {
    return null;
  }
  if (!isReadableUnavailable(unavailable.kind)) {
    throw new Error(unavailable.message);
  }
  return finishToolError(log, startedAt, unavailable.message, {
    tool,
    accountId: account.id,
    connectionId: unavailable.connectionId,
    kind: unavailable.kind,
  });
}

function isReadableUnavailable(kind: string): boolean {
  return kind === "consent-revoked"
    || kind === "consent-expired"
    || kind === "unknown-connection"
    || kind === "no-accounts";
}

function dateOnly(date: Date | null): string | null {
  return date?.toISOString().slice(0, 10) ?? null;
}

function staleDays(lastUpdatedAt: Date | null, dataThrough: string): number | null {
  if (lastUpdatedAt === null) {
    return null;
  }
  const updatedDay = localDayOf(lastUpdatedAt.toISOString());
  const milliseconds = Date.parse(`${updatedDay}T00:00:00.000Z`) - Date.parse(`${dataThrough}T00:00:00.000Z`);
  return Math.max(0, Math.trunc(milliseconds / 86_400_000));
}
