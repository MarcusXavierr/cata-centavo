/** The kinds of investment movement Pluggy reports, in the order totals list them. */
export const INVESTMENT_MOVEMENT_TYPES = {
  buy: "buy",
  sell: "sell",
  tax: "tax",
  transfer: "transfer",
} as const;

export type InvestmentMovementType = (typeof INVESTMENT_MOVEMENT_TYPES)[keyof typeof INVESTMENT_MOVEMENT_TYPES];

/** Every movement type, in the order totals are listed. */
export const INVESTMENT_MOVEMENT_TYPE_ORDER: readonly InvestmentMovementType[] = Object.values(INVESTMENT_MOVEMENT_TYPES);

/**
 * One contribution, redemption, tax charge or transfer on a position. Amounts
 * are positive integer cents; the direction comes from `type`. `null` means the
 * bank did not report the value, or reported a fee of zero.
 */
export type InvestmentMovement = {
  readonly id: string;
  /** The calendar day, `YYYY-MM-DD`. */
  readonly date: string;
  readonly type: InvestmentMovementType;
  readonly grossCents: number;
  readonly netCents: number | null;
  readonly incomeTaxCents: number | null;
  readonly iofCents: number | null;
  readonly description: string | null;
};

/**
 * A position with its whole movement history, fully withdrawn positions
 * included (ADR 0007). `withdrawn` marks the positions `getInvestments` hides.
 */
export type InvestmentHistory = {
  readonly id: string;
  readonly connectionId: string;
  readonly institution: string;
  readonly name: string;
  readonly type: string;
  readonly subtype: string | null;
  readonly currency: string;
  readonly withdrawn: boolean;
  readonly movements: readonly InvestmentMovement[];
};
