import { collectAccounts, type UnavailableConnection } from "./accounts.ts";
import { ACCOUNT_TYPES, type Account } from "./account.ts";
import type { Bill, ListedBillPayment } from "./bill.ts";
import type {
  Bank, BankFailure, BillPaymentFilter, CardSeen, Clock, FlaggedTransaction, Logger, TransactionFilter, TransactionStore,
} from "./contracts.ts";
import type { TransactionMatch } from "./transaction-match.ts";
import { ownerLookup, type OwnerOf } from "./owner.ts";
import type { DerivedTransaction } from "./transaction.ts";

/** The reader's infrastructure dependencies, supplied by the composition root. */
export type TransactionReaderOptions = {
  readonly bank: Bank;
  readonly store: TransactionStore;
  readonly toFailure: (error: unknown) => BankFailure;
  readonly log: Logger;
  readonly clock: Clock;
};

/** Accounts and connection failures after freshness has been reconciled. */
export type LoadResult = {
  readonly accounts: readonly Account[];
  readonly unavailable: readonly UnavailableConnection[];
};

/** The read-through cache boundary used by MCP and CLI callers. */
export type TransactionReader = {
  load(connectionIds: readonly string[]): Promise<LoadResult>;
  query(filter: TransactionFilter): readonly DerivedTransaction[];
  byIds(ids: readonly string[]): readonly DerivedTransaction[];
  flagMatch(filter: TransactionFilter, match: TransactionMatch): readonly FlaggedTransaction[];
  cardRows(accountId: string): readonly DerivedTransaction[];
  dataThrough(accountIds: readonly string[], today: string): ReadonlyMap<string, string>;
  /** The card numbers the cache holds for `accountIds`; see `TransactionStore.cardsSeen`. */
  cardsSeen(accountIds: readonly string[]): readonly CardSeen[];
  /** One card's bills as the walk last saved them; `null` when the bank never answered for them. */
  bills(accountId: string): readonly Bill[] | null;
  /** The dated payments the cached bills list (ADR-0022). */
  billPayments(filter: BillPaymentFilter): readonly ListedBillPayment[];
};

export function createTransactionReader(options: TransactionReaderOptions): TransactionReader {
  const inFlight = new Map<string, Promise<void>>();

  return {
    load: async (connectionIds) => {
      const collected = await collectAccounts(options.bank, connectionIds, options.toFailure, options.clock);
      const ownerOf = ownerLookup(options.bank, options.log);
      await Promise.all(collected.accounts.map((account) => walkIfStale(options, inFlight, account, ownerOf)));
      return collected;
    },
    query: (filter) => options.store.query(filter),
    byIds: (ids) => options.store.byIds(ids),
    flagMatch: (filter, match) => options.store.flagMatch(filter, match),
    cardRows: (accountId) => options.store.cardRows(accountId),
    dataThrough: (accountIds, today) => options.store.dataThrough(accountIds, today),
    cardsSeen: (accountIds) => options.store.cardsSeen(accountIds),
    bills: (accountId) => options.store.bills(accountId),
    billPayments: (filter) => options.store.billPayments(filter),
  };
}

function walkIfStale(
  options: TransactionReaderOptions,
  inFlight: Map<string, Promise<void>>,
  account: Account,
  ownerOf: OwnerOf,
): Promise<void> {
  const existing = inFlight.get(account.id);
  if (existing !== undefined) {
    return existing;
  }
  const walkRows = needsWalk(options.store, account);
  const walkBills = needsBills(options.store, account);
  if (!walkRows && !walkBills) {
    return Promise.resolve();
  }

  const walk = Promise.all(refreshes(options, account, ownerOf, { walkRows, walkBills }))
    .then(() => undefined)
    .finally(() => inFlight.delete(account.id));
  inFlight.set(account.id, walk);
  return walk;
}

/** The two halves of a refresh, run together: the rows' walk, and the card's bills. */
function refreshes(
  options: TransactionReaderOptions,
  account: Account,
  ownerOf: OwnerOf,
  stale: { readonly walkRows: boolean; readonly walkBills: boolean },
): readonly Promise<void>[] {
  const pending: Promise<void>[] = [];
  if (stale.walkRows) {
    pending.push(performWalk(options, account, ownerOf));
  }
  if (stale.walkBills) {
    pending.push(refreshBills(options, account));
  }
  return pending;
}

function needsWalk(store: TransactionStore, account: Account): boolean {
  return isStale(account, store.syncedLastUpdatedAt(account.id));
}

/** Bills carry their own stamp, so a failed bills request is retried alone (ADR-0022). */
function needsBills(store: TransactionStore, account: Account): boolean {
  return account.type === ACCOUNT_TYPES.credit && isStale(account, store.syncedBillsAt(account.id));
}

function isStale(account: Account, synced: string | null | undefined): boolean {
  const current = freshnessStamp(account);
  return current === null || synced !== current;
}

/**
 * Saves one card's bills with their payment lists. A failure keeps the last
 * saved bills and writes no stamp, so the next load asks again; it never makes
 * the card's transactions unavailable.
 */
async function refreshBills(options: TransactionReaderOptions, account: Account): Promise<void> {
  try {
    const bills = await options.bank.getBills(account);
    options.store.replaceBills(account.id, bills, freshnessStamp(account));
  } catch (error) {
    options.log.warn(
      { accountId: account.id, connectionId: account.connectionId, kind: options.toFailure(error).kind },
      "Bills refresh failed; keeping the last saved bills",
    );
  }
}

/**
 * The owner's CPF is stored before the rows, so the same walk's harvest
 * already derives with it.
 */
async function performWalk(options: TransactionReaderOptions, account: Account, ownerOf: OwnerOf): Promise<void> {
  const [rows, owner] = await Promise.all([options.bank.getTransactions(account), ownerOf(account.connectionId)]);
  if (owner !== null) {
    options.store.rememberOwner(account.connectionId, owner);
  }
  const deleted = options.store.replaceAccount(account.id, account.connectionId, rows, freshnessStamp(account));
  options.log.info(
    { accountId: account.id, connectionId: account.connectionId, rows: rows.length, deleted },
    "Walked transactions",
  );
}

function freshnessStamp(account: Account): string | null {
  if (account.lastUpdatedAt === null) {
    return null;
  }
  return account.lastUpdatedAt.toISOString();
}
