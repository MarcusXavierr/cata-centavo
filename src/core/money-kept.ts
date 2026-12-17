import type { DerivedTransaction } from "./transaction.ts";

/** Investimentos, at group level, from any branch. Its subcategories roll up to it. */
const INVESTMENTS_GROUP = "03000000";

/** Interest and dividends: new money, so it stays income (ADR-0014). */
const INTEREST_AND_DIVIDENDS = "03060000";

/**
 * The Open Finance operation codes that mean "moved into or out of a savings
 * pot". Matched exactly, as Pluggy relays them. Adding a code is a data change.
 */
export const SAVINGS_POT_OPERATIONS: ReadonlySet<string> = new Set(["TRANSFERENCIA_SALDO_RESERVADO"]);

/**
 * Money the user set aside is kept, not spent, and taking it back is not
 * income (ADR-0013). Two signals say a row is that:
 *
 * - The bank tags it as a reserved-balance transfer, a savings pot. The code
 *   comes from the wire, not from the description, so it holds for any bank
 *   that sends it and never depends on one bank's wording.
 * - Its resolved category is Investimentos, except interest and dividends.
 *   Being the resolved category, a correction moves a row in or out.
 *
 * Which signal wins over an own transfer, and over a correction, is decided by
 * the order of the rules in `aggregate.ts`, not here.
 */
export function isSavingsPot(row: DerivedTransaction): boolean {
  return row.operationType !== null && SAVINGS_POT_OPERATIONS.has(row.operationType);
}

export function isInvestment(row: DerivedTransaction): boolean {
  return row.category === INVESTMENTS_GROUP && row.subcategory !== INTEREST_AND_DIVIDENDS;
}
