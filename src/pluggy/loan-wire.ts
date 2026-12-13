import { z } from "zod";

/**
 * The raw `GET /loans?itemId=` body, declaring only the fields the loan mapper
 * reads. Nullability follows the shape probe of 2026-12-13 (three contracts on
 * two connections, recorded in `docs/plans/2026-12-13-get-loans-design.md`): a
 * field that was null in any sample is nullable, the rest are required.
 * `contractOutstandingBalance` is nullable because an unknown balance is a state
 * the domain keeps (ADR 0004).
 *
 * `CET` and the rates' `preFixedRate` are fractions, `1` = 100%. `kind` stays an
 * open string here so the mapper can name an unknown value when it rejects it.
 */
export const LOAN = z.object({
  id: z.string().min(1),
  productName: z.string(),
  type: z.string(),
  kind: z.string(),
  contractAmount: z.number(),
  currencyCode: z.string(),
  dueDate: z.string(),
  CET: z.number(),
  nextInstallmentAmount: z.number().nullable(),
  installments: z.object({
    totalNumberOfInstallments: z.number(),
    paidInstallments: z.number(),
    dueInstallments: z.number(),
    pastDueInstallments: z.number(),
  }),
  payments: z.object({
    contractOutstandingBalance: z.number().nullable(),
    contractOutstandingBalanceUpdatedAt: z.string().nullable(),
  }),
  interestRates: z.array(
    z.object({
      taxType: z.string(),
      taxPeriodicity: z.string(),
      preFixedRate: z.number(),
      referentialRateIndexerType: z.string(),
    }),
  ),
});

export type WireLoan = z.infer<typeof LOAN>;

/** Pluggy's offset envelope for `/loans`, the same shape as `INVESTMENT_PAGE`. */
export const LOAN_PAGE = z.object({
  total: z.number(),
  totalPages: z.number(),
  page: z.number(),
  results: z.array(LOAN),
});
