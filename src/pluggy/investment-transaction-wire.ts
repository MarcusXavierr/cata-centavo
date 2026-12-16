import { z } from "zod";

/**
 * The raw `GET /investments/{id}/transactions` body, declaring only the fields
 * the mapper reads. Nullability follows the shape probe of 2026-12-13 (55 rows
 * on 27 positions, recorded in `docs/plans/2026-12-14-investment-transactions-design.md`):
 * a field null in any row is nullable, the rest are required.
 *
 * Rows carry no `investmentId`; the position comes from the request path.
 * `amount` is the gross and is never negative, `netAmount` is what reached the
 * account. `type` stays an open, nullable string so the mapper can name an
 * unknown or missing value when it rejects it. Expense keys other than
 * `incomeTax` and `iof` were null on every row and are not declared.
 */
export const INVESTMENT_TRANSACTION = z.object({
  id: z.string().min(1),
  type: z.string().nullable(),
  date: z.string(),
  amount: z.number(),
  netAmount: z.number().nullable(),
  description: z.string().nullable(),
  expenses: z
    .object({
      incomeTax: z.number().nullable(),
      iof: z.number().nullable(),
    })
    .nullable(),
});

export type WireInvestmentTransaction = z.infer<typeof INVESTMENT_TRANSACTION>;

/** Pluggy's offset envelope for a position's movements, the same shape as `INVESTMENT_PAGE`. */
export const INVESTMENT_TRANSACTION_PAGE = z.object({
  total: z.number(),
  totalPages: z.number(),
  page: z.number(),
  results: z.array(INVESTMENT_TRANSACTION),
});
