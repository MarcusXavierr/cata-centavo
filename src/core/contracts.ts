/**
 * The interfaces core requires of whoever serves it. They live here, not beside
 * their implementations, because a contract belongs to its consumer (ADR §6).
 *
 * Nothing in this file imports from `pluggy/`, `storage/` or `mcp/`, and that
 * includes the Pluggy SDK's types: the vocabulary here is ours (§14.0).
 */

import type { Account } from "./account.ts";
import type { Bill, ListedBillPayment } from "./bill.ts";
import type { CardMember, CardType, NamedCard } from "./cards.ts";
import type { TaxonomyId } from "./taxonomy-tree.ts";
import type { DerivedTransaction, Transaction } from "./transaction.ts";
import type { TransactionSearch } from "./transaction-search.ts";
import type { TransactionMatch } from "./transaction-match.ts";
import type { InvestmentPosition } from "./investment.ts";
import type { LoanContract } from "./loan.ts";
import type { InvestmentHistory } from "./investment-movement.ts";



/** Injectable time. Every freshness and expiry rule reads the clock (ADR §7). */
export type Clock = {
  now(): Date;
};

/** The other half of injectable time: waiting, for the transport's 429 backoff. */
export type Sleep = (milliseconds: number) => Promise<void>;

/** Why a call to the bank failed, in a form core and MCP can switch on. */
export type FailureKind =
  | "auth"
  | "unknown-connection"
  | "rate-limited"
  | "unavailable"
  | "no-accounts"
  | "bad-response"
  | "consent-revoked"
  | "consent-expired";

/** A bank failure with a stable kind for programmatic handling. */
export type BankFailure = {
  readonly kind: FailureKind;
  readonly message: string;
};

/** What travels with a log line. Never a secret's value (ADR §16.2). */
export type LogFields = Readonly<Record<string, unknown>>;

/**
 * The logger core requires of whoever serves it. Declared here rather than next
 * to pino, because a contract belongs to its consumer (ADR §6): `core/` never
 * imports pino, and the test passes a fake instead of mocking a module.
 */
export type Logger = {
  debug(fields: LogFields, message: string): void;
  info(fields: LogFields, message: string): void;
  warn(fields: LogFields, message: string): void;
  error(fields: LogFields, message: string): void;
  child(fields: LogFields): Logger;
};

/**
 * A link to one financial institution. Pluggy calls this an *item*; no human
 * does, so the domain word is "connection" and the translation stays inside
 * `pluggy/mapper.ts` (ADR §14.0).
 */
export type Connection = {
  readonly id: string;
  readonly institution: string;
  /**
   * Left open as a string on purpose. The SDK's `ITEM_STATUSES` omits
   * `PARTIAL_SUCCESS` while its own docblock two lines below describes an item
   * having exactly that status, so the set is not trustworthy enough to close.
   * Phase 0.5 sees real data and can close it then; until then an unrecognised
   * status is displayed rather than rejected, because losing a whole connection
   * report to an unknown enum value is the worse failure.
   */
  readonly status: string;
  /**
   * The finer-grained progress signal underneath `status`, and open for a
   * stronger reason than `status` is: Pluggy's OpenAPI schema declares it a bare
   * `string` with no enum at all, while its prose docs and its own SDK disagree
   * about the members — down to the spelling of the investments one. See
   * `docs/research/pluggy-item-update.md`.
   */
  readonly executionStatus: string | null;
  readonly lastUpdatedAt: Date | null;
  /** The label of what the bank is asking a human for, when it is asking. */
  readonly parameter: string | null;
  /**
   * Why a sync came back `PARTIAL_SUCCESS` — typically a product that hit its
   * Open Finance monthly quota. Empty rather than absent, because a caller that
   * has to check for undefined is a caller that will forget to.
   */
  readonly warnings: readonly string[];
  /** How many consecutive login attempts the institution has refused. */
  readonly failedLogins: number | null;
};

/** An Open Finance consent, as far as our domain is concerned. */
export type Consent = {
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly products: readonly string[];
};

/** What `init` needs from whoever holds the credentials. */
export type Bank = {
  /** Rejects when the credentials are refused. One round trip, no side effects. */
  verifyCredentials(): Promise<void>;
  /** Rejects when the id is unknown, or when the request cannot be made. */
  getConnection(id: string): Promise<Connection>;
  /** Every account on one connection, with the connection's freshness stamped on each. */
  getAccounts(connectionId: string): Promise<readonly Account[]>;
  /** Rejects with a NotFoundError when Pluggy does not know the id. */
  getAccount(accountId: string): Promise<Account>;
  /** Every transaction on one account, walked to the end of the cursor. */
  getTransactions(account: Account): Promise<readonly Transaction[]>;
  /** Every published credit-card statement on one account, newest first. */
  getBills(account: Account): Promise<readonly Bill[]>;
  /** `null` when the endpoint answered with no consent at all — distinct from revoked. */
  getConsent(connectionId: string): Promise<Consent | null>;
  /** Every active investment position on one connection. */
  getInvestments(connectionId: string): Promise<readonly InvestmentPosition[]>;
  /** Every loan, financing and overdraft contract on one connection, settled ones included. */
  getLoans(connectionId: string): Promise<readonly LoanContract[]>;
  /** Every position on one connection, fully withdrawn ones included, with its whole movement history (ADR 0007). */
  getInvestmentHistory(connectionId: string): Promise<readonly InvestmentHistory[]>;
  /** The connection owner's document, `null` when the bank publishes no identity. */
  getIdentity(connectionId: string): Promise<OwnerIdentity | null>;
};

/**
 * The only part of a connection's identity the core ever sees. Pluggy sends a
 * name, emails, phones, addresses and more; the adapter drops all of it.
 */
export type OwnerIdentity = {
  /** Digits only. */
  readonly document: string | null;
  readonly documentType: string | null;
  /** Digits only. A company connection's CNPJ, while `document` names the person behind it (ADR-0024). */
  readonly taxNumber: string | null;
};


/** Any category id in the tree, or the absence of one. */

export type CategoryFilterValue = TaxonomyId | "none";

/** What a cached transaction range is filtered by. */
export type TransactionFilter = {
  readonly accountIds: readonly string[];
  readonly from: string;
  readonly to: string;
  /** Accounts among `accountIds` whose rows are returned whatever their date; `from`/`to` bound every other account. */
  readonly undatedAccountIds?: readonly string[];
  readonly categories?: readonly CategoryFilterValue[];
  readonly minAmountCents?: number;
  readonly maxAmountCents?: number;
  readonly accountType?: Account["type"];
  readonly accountSubtype?: string;
  readonly search?: TransactionSearch;
  /** ANDed with every other field; normalized by `normalizeMatch` (ADR-0015). */
  readonly match?: TransactionMatch;
  readonly limit?: number;
  readonly after?: { readonly localDate: string; readonly id: string };
};

/** A row with one flag per condition of a match, in `conditionLayout` order. */
export type FlaggedTransaction = {
  readonly row: DerivedTransaction;
  readonly flags: readonly boolean[];
};

/** The synchronous relational cache core requires of whoever serves it. */
export type TransactionStore = {
  /** `undefined` when never walked; `null` when walked against an unknown update time. */
  syncedLastUpdatedAt(accountId: string): string | null | undefined;
  replaceAccount(
    accountId: string,
    connectionId: string,
    rows: readonly Transaction[],
    lastUpdatedAt: string | null,
  ): number;
  query(filter: TransactionFilter): readonly DerivedTransaction[];
  byIds(ids: readonly string[]): readonly DerivedTransaction[];
  /**
   * The rows `filter` selects that meet at least one condition of an `any`
   * rule of `match`, each with every condition's flag as SQL computed it. The
   * filter's own `match` and `categories` play no part.
   */
  flagMatch(filter: TransactionFilter, match: TransactionMatch): readonly FlaggedTransaction[];
  /**
   * Every cached row for one card, unbounded by date. The bill derivation needs
   * future-dated instalments and closed-cycle history, neither of which a range filter can express.
   */
  cardRows(accountId: string): readonly DerivedTransaction[];
  /** The newest `local_date` at or before `today`, per connection. */
  dataThrough(accountIds: readonly string[], today: string): ReadonlyMap<string, string>;
  /**
   * Every card number the cache holds for `accountIds`, with how many rows
   * carry it and the first and last day it was used. Rows without a number
   * come back once per account with `lastFour: null` (ADR-0023).
   */
  cardsSeen(accountIds: readonly string[]): readonly CardSeen[];
  /** Stores the owner's CPF for one connection; rows carrying it derive as self-transfers. */
  rememberOwner(connectionId: string, document: string): void;
  /** When one card's bills were last saved: same contract as `syncedLastUpdatedAt` (ADR-0022). */
  syncedBillsAt(accountId: string): string | null | undefined;
  /** Replaces one card's bills and their payments, and stamps them, all or nothing. */
  replaceBills(accountId: string, bills: readonly Bill[], lastUpdatedAt: string | null): void;
  /** One card's bills in the bank's order; `null` when they were never saved. */
  bills(accountId: string): readonly Bill[] | null;
  /** The dated payments the cached bills of `accountIds` list inside `[from, to]`. */
  billPayments(filter: BillPaymentFilter): readonly ListedBillPayment[];
};

/** Which cached bill payments a read selects: those cards, payment dates inside `[from, to]`. */
export type BillPaymentFilter = {
  readonly accountIds: readonly string[];
  readonly from: string;
  readonly to: string;
};

/** The category writes `data.db` accepts. Both are retroactive by construction. */
export type CategoryWriter = {
  setCategory(ids: readonly string[], category: TaxonomyId): {
    readonly updated: number;
    readonly unknownIds: readonly string[];
  };
  /** `affected` counts cached rows that now resolve through this document. */
  setCounterpartyCategory(document: string, category: TaxonomyId): { readonly affected: number };
};

/** A user-provided billing-cycle closing day for one credit card. */
export type ClosingDay = {
  readonly accountId: string;
  readonly day: number;
};

/** Local closing-day writes and reads the credit-card tools require. */
export type ClosingDayStore = {
  list(): readonly ClosingDay[];
  set(accountId: string, day: number): void;
  delete(accountId: string): number;
};

/** A saved spending group as `data.db` holds it; `matchJson` is revalidated on every read (ADR-0019). */
export type StoredSpendingGroup = {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly matchJson: string;
  readonly monthlyLimitCents: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

/** What a save or an update writes; `nameKey` is the folded name two groups may not share. */
export type SpendingGroupFields = Pick<StoredSpendingGroup, "name" | "purpose" | "matchJson" | "monthlyLimitCents"> & {
  readonly nameKey: string;
};

/** Local spending-group reads and writes. `list` is ordered by folded name. */
export type SpendingGroupStore = {
  list(): readonly StoredSpendingGroup[];
  byId(id: string): StoredSpendingGroup | null;
  byNameKey(nameKey: string): StoredSpendingGroup | null;
  insert(fields: SpendingGroupFields): StoredSpendingGroup;
  /** Writes every field; `null` when no group has `id`. */
  update(id: string, fields: SpendingGroupFields): StoredSpendingGroup | null;
  delete(id: string): number;
};

/** One card number as the cache has seen it. */
export type CardSeen = {
  readonly accountId: string;
  /** `null` for the account's rows without a card number. */
  readonly lastFour: string | null;
  readonly rows: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
};

/** What a named card is saved with; the store assigns the id and the timestamps. */
export type NamedCardFields = {
  readonly name: string;
  readonly nameKey: string;
  readonly type: CardType;
  readonly members: readonly CardMember[];
};

/** The cards the user named, in `data.db` (ADR-0023). One card number belongs to at most one name. */
export type NamedCardStore = {
  /** Ordered by folded name, each card's members by account then last four. */
  list(): readonly NamedCard[];
  byId(id: string): NamedCard | null;
  byNameKey(nameKey: string): NamedCard | null;
  /** The named card a number belongs to, if any. */
  memberOwner(accountId: string, lastFour: string): NamedCard | null;
  insert(fields: NamedCardFields): NamedCard;
  /**
   * Writes every field and replaces the member set; `null` when no card has
   * `id`. A rename rewrites, in the same transaction, the saved spending
   * groups whose match names the old name, and lists them.
   */
  update(id: string, fields: NamedCardFields): { readonly card: NamedCard; readonly groupsRenamed: readonly string[] } | null;
  /** Removes the card and its members; `groupsNaming` lists the saved groups whose match still names it. */
  delete(id: string): { readonly deleted: number; readonly groupsNaming: readonly string[] };
};
