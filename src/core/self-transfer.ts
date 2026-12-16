import type { DerivedTransaction } from "./transaction.ts";

/** Same person transfer, at group level, from any branch. Its subcategories roll up to it. */
const SELF_TRANSFER_GROUP = "04000000";

/** Credit card payment: excluded while its parent, Transfers, is ordinary spending. */
const CARD_BILL_PAYMENT = "05100000";

/**
 * Moving money between your own accounts is not spending, and paying a card
 * bill is not spending twice.
 *
 * The card bill lives below the 22, so it is matched against the resolved
 * subcategory, the leaf of the branch that decided the category (ADR-0011).
 * That leaf outlives the enrichment, because the snapshot branch carries the
 * harvested Pluggy leaf. It also follows the user: a card bill payment
 * corrected to another category counts as spending again, and a row or a
 * counterparty corrected to `05100000` is excluded. Same person transfer needs
 * no leaf: a subcategory always sits under the category it came with, so
 * `04010000`–`04030000` are excluded by their group.
 */
export function isSelfTransfer(row: DerivedTransaction): boolean {
  return row.category === SELF_TRANSFER_GROUP || row.subcategory === CARD_BILL_PAYMENT;
}
