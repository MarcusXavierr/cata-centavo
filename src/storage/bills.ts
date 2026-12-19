import type { DatabaseSync } from "node:sqlite";

import type { Bill, BillPayment, ListedBillPayment } from "../core/bill.ts";
import type { BillPaymentFilter, TransactionStore } from "../core/contracts.ts";
import { placeholders } from "./transaction-filters.ts";

type BillStore = Pick<TransactionStore, "syncedBillsAt" | "replaceBills" | "bills" | "billPayments">;

type Statement = ReturnType<DatabaseSync["prepare"]>;

type Writes = {
  readonly db: DatabaseSync;
  readonly deleteBills: Statement;
  readonly deletePayments: Statement;
  readonly insertBill: Statement;
  readonly insertPayment: Statement;
  readonly stamp: Statement;
};

/**
 * Each card's bills as the walk last saved them, with the payments they list
 * (ADR-0022). `position` keeps the bank's order, newest first, so every bill
 * reader sees the list exactly as the bank answered it. Bill ids are not
 * unique here: the client already refuses a repeated id on one card.
 */
export function createBillStore(db: DatabaseSync): BillStore {
  const writes: Writes = {
    db,
    deleteBills: db.prepare("DELETE FROM bills WHERE account_id = ?"),
    deletePayments: db.prepare("DELETE FROM bill_payments WHERE account_id = ?"),
    insertBill: db.prepare(`
      INSERT INTO bills (account_id, position, id, closing_date, due_date, total_cents, currency,
        minimum_payment_cents, finance_charges_cents, payments_cents, payment_count)
      VALUES (${placeholders(11)})
    `),
    insertPayment: db.prepare(`
      INSERT INTO bill_payments (account_id, bill_id, position, payment_id, amount_cents, payment_date, payment_mode)
      VALUES (${placeholders(7)})
    `),
    stamp: db.prepare(`
      INSERT INTO bill_sync (account_id, last_updated_at) VALUES (?, ?)
      ON CONFLICT(account_id) DO UPDATE SET last_updated_at = excluded.last_updated_at
    `),
  };
  const readStamp = db.prepare("SELECT last_updated_at FROM bill_sync WHERE account_id = ?");
  const readBills = db.prepare("SELECT * FROM bills WHERE account_id = ? ORDER BY position");
  const readPayments = db.prepare("SELECT * FROM bill_payments WHERE account_id = ? ORDER BY bill_id, position");

  return {
    syncedBillsAt: (accountId) => {
      const row = readStamp.get(accountId);
      if (row === undefined) {
        return undefined;
      }
      return nullableText(row["last_updated_at"]);
    },
    replaceBills: (accountId, bills, lastUpdatedAt) => replaceBills(writes, accountId, bills, lastUpdatedAt),
    bills: (accountId) => {
      if (readStamp.get(accountId) === undefined) {
        return null;
      }
      const payments = paymentsByBill(readPayments.all(accountId));
      return readBills.all(accountId).map((row) => rowToBill(row, payments.get(String(row["id"])) ?? []));
    },
    billPayments: (filter) => listedPayments(db, filter),
  };
}

function replaceBills(writes: Writes, accountId: string, bills: readonly Bill[], lastUpdatedAt: string | null): void {
  writes.db.exec("BEGIN");
  try {
    writes.deleteBills.run(accountId);
    writes.deletePayments.run(accountId);
    bills.forEach((bill, position) => {
      writes.insertBill.run(
        accountId, position, bill.id, bill.closingDate, bill.dueDate, bill.totalCents, bill.currency,
        bill.minimumPaymentCents, bill.financeChargesCents, bill.paymentsCents, bill.paymentCount,
      );
      bill.payments.forEach((payment, index) => {
        writes.insertPayment.run(accountId, bill.id, index, payment.id, payment.amountCents, payment.date, payment.mode);
      });
    });
    writes.stamp.run(accountId, lastUpdatedAt);
    writes.db.exec("COMMIT");
  } catch (error) {
    writes.db.exec("ROLLBACK");
    throw error;
  }
}

function listedPayments(db: DatabaseSync, filter: BillPaymentFilter): readonly ListedBillPayment[] {
  if (filter.accountIds.length === 0) {
    return [];
  }
  const rows = db.prepare(`
    SELECT * FROM bill_payments
    WHERE account_id IN (${placeholders(filter.accountIds.length)})
      AND payment_date IS NOT NULL AND payment_date BETWEEN ? AND ?
    ORDER BY account_id, payment_date, bill_id, position
  `).all(...filter.accountIds, filter.from, filter.to);
  return rows.map((row) => ({
    accountId: String(row["account_id"]),
    billId: String(row["bill_id"]),
    position: Number(row["position"]),
    ...rowToPayment(row),
    date: String(row["payment_date"]),
  }));
}

function paymentsByBill(rows: readonly Record<string, unknown>[]): ReadonlyMap<string, readonly BillPayment[]> {
  const grouped = new Map<string, BillPayment[]>();
  for (const row of rows) {
    const billId = String(row["bill_id"]);
    grouped.set(billId, [...(grouped.get(billId) ?? []), rowToPayment(row)]);
  }
  return grouped;
}

function rowToBill(row: Record<string, unknown>, payments: readonly BillPayment[]): Bill {
  return {
    id: String(row["id"]),
    closingDate: nullableText(row["closing_date"]),
    dueDate: String(row["due_date"]),
    totalCents: Number(row["total_cents"]),
    currency: String(row["currency"]),
    minimumPaymentCents: nullableNumber(row["minimum_payment_cents"]),
    financeChargesCents: Number(row["finance_charges_cents"]),
    paymentsCents: Number(row["payments_cents"]),
    paymentCount: Number(row["payment_count"]),
    payments,
  };
}

function rowToPayment(row: Record<string, unknown>): BillPayment {
  return {
    id: nullableText(row["payment_id"]),
    amountCents: Number(row["amount_cents"]),
    date: nullableText(row["payment_date"]),
    mode: nullableText(row["payment_mode"]),
  };
}

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value);
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return Number(value);
}
