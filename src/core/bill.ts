import { addMonths, nextDayOfMonth } from "./calendar.ts";

/**
 * A credit card statement as we speak of it. Money in integer cents; dates as
 * `YYYY-MM-DD` taken from the payload's UTC parts, because the connectors send
 * a calendar date wearing a time — `00:00:00.000Z` on the real one and
 * `03:00:00.000Z` on the sandbox — and in UTC−3 the second parses to the
 * previous day (ADR §14.3).
 *
 * Charges and payments are summed at the boundary rather than passed through.
 * ADR §16.2 records an unbounded nested array dominating a response; these are
 * the same shape. The payment list is kept as well, because the bill-payment
 * rule reads it (ADR-0022); the tool output stays summed.
 */
export type Bill = {
  readonly id: string;
  readonly closingDate: string | null;
  readonly dueDate: string;
  readonly totalCents: number;
  readonly currency: string;
  readonly minimumPaymentCents: number | null;
  readonly financeChargesCents: number;
  readonly paymentsCents: number;
  readonly paymentCount: number;
  /**
   * The bank's own list of what paid earlier bills. Read by the bill-payment
   * rule, never printed: the tools show `paymentsCents` and `paymentCount`.
   */
  readonly payments: readonly BillPayment[];
};

/** One payment a bill lists. `date` is the payment's UTC day, like the bill's own dates. */
export type BillPayment = {
  readonly id: string | null;
  readonly amountCents: number;
  readonly date: string | null;
  readonly mode: string | null;
};

/** A cached bill payment with a date, as the bill-payment rule reads it. */
export type ListedBillPayment = BillPayment & {
  readonly accountId: string;
  readonly billId: string;
  /** The payment's place on its bill, which tells two id-less payments apart. */
  readonly position: number;
  readonly date: string;
};

export const ClosingDateSource = {
  openBill: "open-bill",
  lastClosed: "last-closed",
  local: "local",
  dueDate: "due-date",
} as const;

export type ClosingDateSource = (typeof ClosingDateSource)[keyof typeof ClosingDateSource];

export type OpenCycle = {
  readonly openCycle: string;
  readonly source: ClosingDateSource;
};

export function identifyOpenCycle(
  bills: readonly Bill[],
  storedDay: number | null,
  balanceDueDate: string | null,
  today: string,
): OpenCycle | null {
  const latestBill = newestBill(bills);
  if (latestBill !== null) {
    if (billIsOpen(latestBill, today)) {
      return {
        openCycle: cycleOf(latestBill.dueDate),
        source: ClosingDateSource.openBill,
      };
    }

    return {
      openCycle: addMonths(cycleOf(latestBill.dueDate), 1),
      source: ClosingDateSource.lastClosed,
    };
  }

  if (storedDay !== null) {
    return {
      openCycle: cycleFromStoredDay(storedDay, balanceDueDate, today),
      source: ClosingDateSource.local,
    };
  }

  if (balanceDueDate !== null) {
    return {
      openCycle: addMonths(cycleOf(balanceDueDate), 1),
      source: ClosingDateSource.dueDate,
    };
  }

  return null;
}

function billIsOpen(bill: Bill, today: string): boolean {
  if (bill.closingDate !== null) {
    return bill.closingDate >= today;
  }
  return bill.dueDate > today;
}

/** The bill the rest of the list is measured against: latest closing date, or due date when the connector omits it. */
export function newestBill(bills: readonly Bill[]): Bill | null {
  let newest: Bill | null = null;
  for (const candidate of bills) {
    if (newest === null || billDate(candidate) > billDate(newest)) {
      newest = candidate;
    }
  }
  return newest;
}

function billDate(bill: Bill): string {
  if (bill.closingDate !== null) {
    return bill.closingDate;
  }
  return bill.dueDate;
}

/**
 * The open cycle from a locally stored closing day, tagged by the month it
 * falls due.
 *
 * The tag exists to be compared against `billForecastDate`, which Pluggy writes
 * against a `Bill`, and a `Bill` is identified by its `dueDate`. The other three
 * sources read that month straight off a due date; this one holds a closing day
 * and has to shift it. A card closing on the 25th and falling due on the 5th
 * closes in one month and is due in the next, so its cycle carries the later
 * tag (issue #13).
 *
 * A due day equal to the closing day shifts too. A bill cannot close and fall
 * due on the same day, because that leaves no days to pay it, so the two
 * matching means the due date is a month away rather than none.
 *
 * `balanceDueDate` supplies the due day. Without it there is no closing-to-due
 * interval anywhere in the data, so the closing month stands as the best
 * available guess rather than a refusal.
 */
function cycleFromStoredDay(storedDay: number, balanceDueDate: string | null, today: string): string {
  const closingCycle = closingCycleFromStoredDay(storedDay, today);

  if (balanceDueDate !== null && dayOf(balanceDueDate) <= storedDay) {
    return addMonths(closingCycle, 1);
  }
  return closingCycle;
}

/** The month the open cycle closes in. A day landing on the closing day closes it. */
function closingCycleFromStoredDay(storedDay: number, today: string): string {
  return cycleOf(nextDayOfMonth(today, storedDay));
}

function dayOf(date: string): number {
  return Number(date.slice(8, 10));
}

/**
 * Whether a row's bill forecast puts it on a cycle after the open one. Pluggy writes `"0001-01"`
 * when it has not assigned the row a cycle yet; that is a later cycle, not January of year one.
 * The bill summary and the plan list both ask this question, so this is the only answer.
 */
export function isFutureCycle(billForecastDate: string | null, openCycle: string): boolean {
  // Stryker disable all: the `billForecastDate !== null` guard is redundant — a null forecast coerces to NaN and is already false in the `> openCycle` comparison.
  return billForecastDate === "0001-01"
    || (billForecastDate !== null && billForecastDate > openCycle);
  // Stryker restore all
}

/**
 * The month a cycle closes in, read back off its tag.
 *
 * The tag is a due month, so a card whose due day falls on or before its
 * closing day closes in the month before the one it is tagged with. Callers
 * that have to place the closing day on a calendar go through here rather than
 * assuming the tag is the closing month.
 */
export function closingCycleOf(openCycle: string, closingDay: number, dueDay: number | null): string {
  if (dueDay !== null && dueDay <= closingDay) {
    return addMonths(openCycle, -1);
  }
  return openCycle;
}

function cycleOf(date: string): string {
  return date.slice(0, 7);
}
