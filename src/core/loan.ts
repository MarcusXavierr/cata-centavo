/** The kinds of credit contract the domain distinguishes. */
export const LOAN_KINDS = {
  loan: "loan",
  financing: "financing",
  invoiceFinancing: "invoiceFinancing",
  overdraft: "overdraft",
} as const;

export type LoanKind = (typeof LOAN_KINDS)[keyof typeof LOAN_KINDS];

/** How many instalments a contract has, and where each one stands. */
export type LoanInstalments = {
  readonly total: number;
  readonly paid: number;
  readonly remaining: number;
  readonly overdue: number;
};

/** The rate the bank reports as effective, as percent strings. */
export type EffectiveRate = {
  readonly periodicity: string;
  readonly fixedPercent: string;
  readonly indexer: string;
};

/**
 * A provider-independent loan, financing or overdraft contract. It is not an
 * account (ADR 0004). `null` means the bank did not report the value.
 */
export type LoanContract = {
  readonly id: string;
  readonly connectionId: string;
  readonly institution: string;
  readonly productName: string;
  readonly productType: string;
  readonly kind: LoanKind;
  readonly currency: string;
  readonly contractAmountCents: number;
  readonly outstandingCents: number | null;
  readonly balanceUpdatedAt: Date | null;
  readonly nextInstalmentAmountCents: number | null;
  /** The contract's final date, `YYYY-MM-DD`. The bank reports no next instalment date. */
  readonly contractDueDate: string;
  readonly instalments: LoanInstalments;
  readonly cetAnnualPercent: string | null;
  readonly effectiveRate: EffectiveRate | null;
};
