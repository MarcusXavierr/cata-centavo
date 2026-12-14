import { isFutureCycle } from "./bill.ts";
import { isSelfTransfer } from "./self-transfer.ts";
import type { DerivedTransaction } from "./transaction.ts";

export type BillRowPartition = {
  readonly openCycleRows: readonly DerivedTransaction[];
  readonly futureRows: readonly DerivedTransaction[];
};

export type BillCommitment = {
  readonly materializedCents: number;
  readonly impliedCents: number;
  readonly futureCents: number;
  readonly committedCents: number;
};

/** Sums posted rows in bill sign, where a purchase increases the amount due. */
export function derivePostedCents(rows: readonly DerivedTransaction[]): number {
  let postedCents = 0;
  for (const row of rows) {
    if (isSelfTransfer(row)) {
      continue;
    }
    postedCents -= row.amountCents;
  }
  return postedCents;
}

/**
 * Future instalments, measured two ways: the rows already assigned to later cycles, and what the
 * open-cycle positions imply (`impliedInstalmentCents`, from plan identity). Only the larger total
 * is subtracted from utilized credit.
 */
export function deriveBillCommitment(
  partition: BillRowPartition,
  utilizationCents: number,
  impliedCents: number,
): BillCommitment {
  let materializedCents = 0;
  for (const row of partition.futureRows) {
    materializedCents -= row.amountCents;
  }

  const futureCents = Math.max(materializedCents, impliedCents);
  return {
    materializedCents,
    impliedCents,
    futureCents,
    committedCents: utilizationCents - futureCents,
  };
}

/** Separates rows that affect the open cycle from rows assigned to later cycles. */
export function partitionBillRows(
  rows: readonly DerivedTransaction[],
  openCycle: string,
  openBillId: string | null,
): BillRowPartition {
  const openCycleRows: DerivedTransaction[] = [];
  const futureRows: DerivedTransaction[] = [];

  for (const row of rows) {
    if (belongsToOpenBill(row, openBillId)) {
      openCycleRows.push(row);
      continue;
    }

    if (row.billId !== null) {
      continue;
    }

    if (isFutureCycle(row.billForecastDate, openCycle)) {
      futureRows.push(row);
      continue;
    }

    openCycleRows.push(row);
  }

  return { openCycleRows, futureRows };
}

function belongsToOpenBill(row: DerivedTransaction, openBillId: string | null): boolean {
  return openBillId !== null && row.billId === openBillId;
}

