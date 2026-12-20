import type { Account } from "../../src/core/account.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import type { ToolDeps } from "../../src/mcp/tools/result.ts";
import { bill } from "./bill-builder.ts";
import { account, connection } from "./fake-bank.ts";
import { fakeLogger } from "./fake-logger.ts";
import { fakeSource, type FakeSource } from "./fake-source.ts";
import { fixedClock } from "./fixed-clock.ts";
import { tx } from "./transaction-builder.ts";

const FOOD = "11000000";

/** A credit card account on `conn-1` with no balance due date. */
export function creditCard(id: string): Account {
  return account(id, {
    type: "CREDIT",
    subtype: "CREDIT_CARD",
    credit: { limitCents: 100_000, availableLimitCents: 80_000, balanceCloseDate: null, balanceDueDate: null, brand: "Mastercard", ownCardLastFour: null },
  });
}

/** Where a purchase was made: the checking account `acc-1`, or a card and the bill it landed on. */
export type PaidWith = "checking" | { readonly card: string; readonly billId: string | null };

/** A food purchase. */
export function spend(id: string, localDate: string, amountCents: number, paidWith: PaidWith): Transaction {
  const base = { id, localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, categoryId: FOOD };
  if (paidWith === "checking") {
    return tx(base);
  }
  return tx({ ...base, accountId: paidWith.card, accountType: "CREDIT", accountSubtype: "CREDIT_CARD", billId: paidWith.billId });
}

/** `card-1` closes on the 8th: October's bill closes 8 Nov, November's closes 8 Dec. */
export const CARD_ONE_BILLS = [
  bill({ id: "oct", closingDate: "2026-11-08", dueDate: "2026-11-15" }),
  bill({ id: "nov", closingDate: "2026-12-08", dueDate: "2026-12-15" }),
];

/** `card-2` closes on the 25th. */
export const CARD_TWO_BILLS = [bill({ id: "c2-nov", closingDate: "2026-11-25", dueDate: "2026-12-02" })];

/** Two card purchases on November's bill (one dated in December), one on October's, and a December PIX. */
export const BILL_CYCLE_ROWS: readonly Transaction[] = [
  spend("c-nov20", "2026-11-20", -10_000, { card: "card-1", billId: "nov" }),
  spend("c-dec03", "2026-12-03", -5_000, { card: "card-1", billId: "nov" }),
  spend("c-nov05", "2026-11-05", -3_000, { card: "card-1", billId: "oct" }),
  spend("pix-dec03", "2026-12-03", -2_000, "checking"),
];

export type CardSpendingDeps = ToolDeps & {
  readonly source: FakeSource;
  readonly bankCalls: readonly string[];
};

/**
 * A checking account and two cards behind the real in-memory SQLite reader,
 * with no stored closing day. The clock reads 15:00 UTC on `today`.
 */
export function cardSpendingDeps(rows: readonly Transaction[], today = "2026-12-20", unreachableBills: readonly string[] = []): CardSpendingDeps {
  const byAccount: Record<string, Transaction[]> = {};
  for (const row of rows) {
    byAccount[row.accountId] = [...(byAccount[row.accountId] ?? []), row];
  }
  const source = fakeSource({
    connections: [connection("conn-1")],
    accounts: { "conn-1": [account("acc-1"), creditCard("card-1"), creditCard("card-2")] },
    transactions: byAccount,
    bills: { "card-1": CARD_ONE_BILLS, "card-2": CARD_TWO_BILLS },
    unreachableBills,
  });
  return {
    source,
    reader: source.reader,
    writer: source.writer,
    spendingGroups: source.spendingGroups ?? null,
    clock: fixedClock(new Date(`${today}T15:00:00.000Z`)),
    log: fakeLogger(),
    bankCalls: source.bank.calls,
  };
}
