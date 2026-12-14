import type { UnavailableConnection } from "./accounts.ts";
import type { Bank, BankFailure } from "./contracts.ts";
import type { LoanContract } from "./loan.ts";

/** Contracts collected across selected connections and any failed requests. */
export type CollectedLoans = {
  readonly contracts: readonly LoanContract[];
  readonly unavailable: readonly UnavailableConnection[];
};

/** Outstanding balances grouped by currency without converting between currencies. */
export type LoanSummary = {
  readonly currency: string;
  readonly outstandingCents: number;
};

/** Collects contracts concurrently, preserving partial successful data. */
export async function collectLoans(
  bank: Bank,
  connectionIds: readonly string[],
  toFailure: (error: unknown) => BankFailure,
): Promise<CollectedLoans> {
  const settled = await Promise.allSettled(connectionIds.map((connectionId) => bank.getLoans(connectionId)));
  const contracts: LoanContract[] = [];
  const unavailable: UnavailableConnection[] = [];

  for (const [index, result] of settled.entries()) {
    if (result.status === "rejected") {
      unavailable.push({ connectionId: connectionIds[index]!, ...toFailure(result.reason) });
      continue;
    }
    contracts.push(...result.value);
  }

  return { contracts, unavailable };
}

/** Paid off: nothing owed and nothing due or overdue. An unknown balance is never settled. */
export function isSettled(contract: LoanContract): boolean {
  return contract.outstandingCents === 0 && contract.instalments.remaining === 0 && contract.instalments.overdue === 0;
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/** Orders contracts by end date, then id, without mutating the caller's array. */
export function sortLoans(contracts: readonly LoanContract[]): LoanContract[] {
  return [...contracts].sort(
    (left, right) => compareText(left.contractDueDate, right.contractDueDate) || compareText(left.id, right.id),
  );
}

/** Sums known outstanding balances by currency, returning currencies ascending. */
export function summarizeLoans(contracts: readonly LoanContract[]): readonly LoanSummary[] {
  const totals = new Map<string, number>();
  for (const { currency, outstandingCents } of contracts) {
    if (outstandingCents !== null) {
      totals.set(currency, (totals.get(currency) ?? 0) + outstandingCents);
    }
  }

  return [...totals.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([currency, outstandingCents]) => ({ currency, outstandingCents }));
}
