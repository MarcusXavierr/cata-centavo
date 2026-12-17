import { ACCOUNT_TYPES } from "./account.ts";
import { isManualCategory } from "./category-source.ts";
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
 *
 * The spending totals use `isExcludedTransfer` instead (ADR-0018); recurring
 * payments and the bill summary keep this one.
 */
export function isSelfTransfer(row: DerivedTransaction): boolean {
  return row.category === SELF_TRANSFER_GROUP || row.subcategory === CARD_BILL_PAYMENT;
}

/**
 * The category half of what the spending totals leave out (ADR-0018). Same as
 * `isSelfTransfer`, except that a checking-account debit only Pluggy called a
 * card bill payment is not left out by that label: the match with a connected
 * card decides (`billPayment`), so a payment to a card that isn't connected
 * keeps counting. A correction to `05100000` still excludes.
 */
export function isExcludedTransfer(row: DerivedTransaction): boolean {
  return row.category === SELF_TRANSFER_GROUP || (row.subcategory === CARD_BILL_PAYMENT && !isLabelOnlyCheckingDebit(row));
}

/** A checking-account debit whose category nobody corrected: for it, the label alone decides nothing. */
function isLabelOnlyCheckingDebit(row: DerivedTransaction): boolean {
  return row.accountType === ACCOUNT_TYPES.bank && row.amountCents < 0 && !isManualCategory(row);
}
