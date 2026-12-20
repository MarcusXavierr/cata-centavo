import type { Account } from "../../src/core/account.ts";
import type { Bill } from "../../src/core/bill.ts";
import type { InvestmentPosition } from "../../src/core/investment.ts";
import type { InvestmentHistory, InvestmentMovement } from "../../src/core/investment-movement.ts";
import type { LoanContract } from "../../src/core/loan.ts";
import type { Bank, Connection, Consent, OwnerIdentity } from "../../src/core/contracts.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { AuthError, NotFoundError } from "../../src/pluggy/errors.ts";

export type FakeBankOptions = {
  readonly connections?: readonly Connection[];
  readonly accounts?: Readonly<Record<string, readonly Account[]>>;
  readonly transactions?: Readonly<Record<string, readonly Transaction[]>>;
  readonly bills?: Readonly<Record<string, readonly Bill[]>>;
  readonly investments?: Readonly<Record<string, readonly InvestmentPosition[]>>;
  readonly loans?: Readonly<Record<string, readonly LoanContract[]>>;
  readonly investmentHistory?: Readonly<Record<string, readonly InvestmentHistory[]>>;
  /** When set, `verifyCredentials` rejects with an `AuthError` carrying it. */
  readonly credentialsRejected?: string;
  /** Ids that fail with something other than "not found". */
  readonly unreachable?: Readonly<Record<string, Error>>;
  /** An id with no entry answers `null`, the same as an empty `results` from Pluggy. */
  readonly consents?: Readonly<Record<string, Consent | null>>;
  /**
   * Ids whose `getConsent` fails, independently of `unreachable`. A connection
   * and its consent are two separate requests that settle independently
   * (`core/diagnose.ts`), so a fake that could only break both together could
   * not exercise either half alone.
   */
  readonly unreachableConsent?: Readonly<Record<string, Error>>;
  /** A connection with no entry publishes no identity (`null`). */
  readonly identities?: Readonly<Record<string, OwnerIdentity | null>>;
  /** Connections whose `getIdentity` rejects. */
  readonly unreachableIdentity?: readonly string[];
  /** Card account ids whose `getBills` rejects as a 503 would; their transactions still answer. */
  readonly unreachableBills?: readonly string[];
};

export type FakeBank = Bank & {
  readonly calls: readonly string[];
};

/**
 * A `Bank` that answers from a fixed list. Unknown ids reject with the real
 * `NotFoundError`, so callers are tested against the same classification they
 * will face in production.
 */
export function fakeBank(options: FakeBankOptions = {}): FakeBank {
  const connections = options.connections ?? [];
  const accounts = options.accounts ?? {};
  const transactions = options.transactions ?? {};
  const bills = options.bills ?? {};
  const unreachable = options.unreachable ?? {};
  const consents = options.consents ?? {};
  const unreachableConsent = options.unreachableConsent ?? {};
  const investments = options.investments ?? {};
  const loans = options.loans ?? {};
  const histories = options.investmentHistory ?? {};

  const calls: string[] = [];

  function answer(id: string): Connection {
    const found = connections.find((candidate) => candidate.id === id);
    if (found === undefined) {
      throw new NotFoundError("not found — wrong id, or an id from another Pluggy account", 404);
    }

    return found;
  }

  function throwIfUnreachable(id: string): void {
    const failure = unreachable[id];
    if (failure !== undefined) {
      throw failure;
    }
  }

  function throwIfConsentUnreachable(id: string): void {
    const failure = unreachableConsent[id];
    if (failure !== undefined) {
      throw failure;
    }
  }

  return {
    calls,

    verifyCredentials: async () => {
      calls.push("verifyCredentials");
      if (options.credentialsRejected !== undefined) {
        throw new AuthError(options.credentialsRejected, 401);
      }
    },

    getConnection: async (id) => {
      calls.push(id);
      throwIfUnreachable(id);
      return answer(id);
    },

    getAccounts: async (connectionId) => {
      calls.push(`getAccounts:${connectionId}`);
      throwIfUnreachable(connectionId);
      answer(connectionId);
      return accounts[connectionId] ?? [];
    },

    getAccount: async (accountId) => {
      calls.push(`getAccount:${accountId}`);
      throwIfUnreachable(accountId);
      const found = Object.values(accounts).flat().find((candidate) => candidate.id === accountId);
      if (found === undefined) {
        throw new NotFoundError("not found — wrong id, or an id from another Pluggy account", 404);
      }

      return found;
    },

    getTransactions: async (account) => {
      calls.push(`transactions:${account.id}`);
      throwIfUnreachable(account.connectionId);
      return transactions[account.id] ?? [];
    },

    getBills: async (account) => {
      calls.push(`bills:${account.id}`);
      throwIfUnreachable(account.connectionId);
      if (options.unreachableBills?.includes(account.id) === true) {
        throw new Error(`bills for ${account.id} are unavailable`);
      }
      return bills[account.id] ?? [];
    },
    getInvestments: async (connectionId) => {
      calls.push(`investments:${connectionId}`);
      throwIfUnreachable(connectionId);
      answer(connectionId);
      return investments[connectionId] ?? [];
    },

    getLoans: async (connectionId) => {
      calls.push(`loans:${connectionId}`);
      throwIfUnreachable(connectionId);
      answer(connectionId);
      return loans[connectionId] ?? [];
    },

    getInvestmentHistory: async (connectionId) => {
      calls.push(`investment-history:${connectionId}`);
      throwIfUnreachable(connectionId);
      answer(connectionId);
      return histories[connectionId] ?? [];
    },

    getConsent: async (connectionId) => {
      calls.push(`getConsent:${connectionId}`);
      throwIfConsentUnreachable(connectionId);
      return consents[connectionId] ?? null;
    },

    getIdentity: async (connectionId) => {
      calls.push(`identity:${connectionId}`);
      if (options.unreachableIdentity?.includes(connectionId) === true) {
        throw new Error(`identity for ${connectionId} is unavailable`);
      }
      return options.identities?.[connectionId] ?? null;
    },
  };
}


/** A connection in the state a healthy, freshly synced one comes back in. */
export function connection(id: string, overrides: Partial<Connection> = {}): Connection {
  return {
    id,
    institution: "Nubank",
    status: "UPDATED",
    executionStatus: "SUCCESS",
    lastUpdatedAt: new Date("2026-07-25T09:00:00.000Z"),
    parameter: null,
    warnings: [],
    failedLogins: 0,
    ...overrides,
  };
}

/** An account with a healthy checking-account default. */
export function account(id: string, overrides: Partial<Account> = {}): Account {
  return {
    id,
    connectionId: "conn-1",
    institution: "Nubank",
    name: `Account ${id}`,
    type: "BANK",
    subtype: "CHECKING_ACCOUNT",
    amountCents: 12_345,
    currency: "BRL",
    lastUpdatedAt: new Date("2026-07-25T09:00:00.000Z"),
    credit: null,
    ...overrides,
  };
}

/** An active investment position with a healthy BRL default. */
export function investmentPosition(id: string, overrides: Partial<InvestmentPosition> = {}): InvestmentPosition {
  return {
    id,
    connectionId: "conn-1",
    institution: "Nubank",
    name: `Investment ${id}`,
    type: "FIXED_INCOME",
    subtype: null,
    balanceCents: 12_345,
    currency: "BRL",
    quantity: null,
    ...overrides,
  };
}

/** An open personal loan with a healthy BRL default. */
export function loanContract(id: string, overrides: Partial<LoanContract> = {}): LoanContract {
  return {
    id,
    connectionId: "conn-1",
    institution: "Nubank",
    productName: `Loan ${id}`,
    productType: "CREDITO_PESSOAL_SEM_CONSIGNACAO",
    kind: "loan",
    currency: "BRL",
    contractAmountCents: 120_000,
    outstandingCents: 90_000,
    balanceUpdatedAt: new Date("2026-12-12T09:00:00.000Z"),
    nextInstalmentAmountCents: 30_000,
    contractDueDate: "2027-04-10",
    instalments: { total: 4, paid: 1, remaining: 3, overdue: 0 },
    cetAnnualPercent: "23.4567",
    effectiveRate: { periodicity: "YEARLY", fixedPercent: "21.3456", indexer: "PRE_FIXADO" },
    ...overrides,
  };
}

/** A held BRL position with no movements, ready for `movements` to be filled in. */
export function investmentHistory(id: string, overrides: Partial<InvestmentHistory> = {}): InvestmentHistory {
  return {
    id,
    connectionId: "conn-1",
    institution: "Nubank",
    name: `Investment ${id}`,
    type: "FIXED_INCOME",
    subtype: "CDB",
    currency: "BRL",
    withdrawn: false,
    movements: [],
    ...overrides,
  };
}

/** A contribution whose net equals its gross and that withheld nothing. */
export function investmentMovement(id: string, overrides: Partial<InvestmentMovement> = {}): InvestmentMovement {
  return {
    id,
    date: "2026-03-01",
    type: "buy",
    grossCents: 100_000,
    netCents: 100_000,
    incomeTaxCents: null,
    iofCents: null,
    description: null,
    ...overrides,
  };
}

/** Three healthy connections, each with one checking account and one card. */
export function threeConnections(): Required<Pick<FakeBankOptions, "connections" | "accounts">> {
  const connections = [connection("conn-1"), connection("conn-2"), connection("conn-3")];
  const accounts = Object.fromEntries(
    connections.map((candidate, index) => [
      candidate.id,
      [
        account(`acc-${index * 2 + 1}`, { connectionId: candidate.id }),
        account(`acc-${index * 2 + 2}`, {
          connectionId: candidate.id,
          type: "CREDIT",
          subtype: "CREDIT_CARD",
          credit: {
            limitCents: 100_000,
            availableLimitCents: 80_000,
            balanceCloseDate: null,
            balanceDueDate: null,
            brand: "Mastercard",
            ownCardLastFour: null,
          },
        }),
      ],
    ]),
  );

  return { connections, accounts };
}
