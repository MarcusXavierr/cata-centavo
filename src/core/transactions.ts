import { collectAccounts, type UnavailableConnection } from "./accounts.ts";
import type { Account } from "./account.ts";
import type { Bank, BankFailure, CardSeen, Clock, FlaggedTransaction, Logger, TransactionFilter, TransactionStore } from "./contracts.ts";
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
  if (!needsWalk(options.store, account)) {
    return Promise.resolve();
  }

  const walk = performWalk(options, account, ownerOf).finally(() => inFlight.delete(account.id));
  inFlight.set(account.id, walk);
  return walk;
}

function needsWalk(store: TransactionStore, account: Account): boolean {
  const current = freshnessStamp(account);
  if (current === null) {
    return true;
  }
  return store.syncedLastUpdatedAt(account.id) !== current;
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
