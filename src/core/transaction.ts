import type { AccountType } from "./account.ts";
import type { ResolvedCategory } from "./category-source.ts";


/**
 * A transaction as we speak of it, which is not as Pluggy speaks of it (ADR §14.0).
 *
 * Two fields carry corrections that cost real money if reversed, both recorded
 * in `docs/plans/2026-07-26-phase-2-transactions-design.md`:
 *
 * - `amountCents` is normalized: negative is money out on every account type.
 * - `currency` is the account's currency, the unit `amountCents` is denominated
 *   in, never the purchase's original currency.
 *
 * The detail fields are extracted at map time rather than kept as raw Pluggy
 * blobs, so SQL can use them in later derivation rules and the MCP boundary can
 * expose our vocabulary.
 */
export type Transaction = {
  readonly id: string;
  readonly accountId: string;
  readonly connectionId: string;
  readonly accountType: AccountType;
  readonly accountSubtype: string | null;
  /** The instant as reported, untruncated. */
  readonly occurredAt: string;
  /** The calendar day in `America/Sao_Paulo`, `YYYY-MM-DD`. What ranges filter on. */
  readonly localDate: string;
  readonly amountCents: number;
  readonly currency: string;
  /** Populated only when the purchase was made in another currency. */
  readonly originalAmountCents: number | null;
  readonly originalCurrency: string | null;
  readonly description: string;
  readonly descriptionNorm: string;
  /** The leaf id Pluggy reported, unrolled. The group is derived at read time. */
  readonly categoryId: string | null;
  /** Counterparty CPF/CNPJ, digits only (ADR §12.2). Absent on cards. */
  readonly document: string | null;
  readonly counterpartyName: string | null;
  readonly paymentMethod: string | null;
  /** Absent on bank rows. */
  readonly mcc: string | null;
  readonly billId: string | null;
  /**
   * The cycle Pluggy forecasts this row onto, `YYYY-MM`. Absent on most rows.
   * `"0001-01"` is a sentinel meaning "an instalment with no cycle assigned
   * yet", not a date. Unreliable as an absolute value — one connector stamps
   * the closed cycle onto purchases made after it closed — so it is only ever
   * compared against the open cycle, never read as the truth.
   */
  readonly billForecastDate: string | null;
  readonly instalmentNumber: number | null;
  readonly instalmentTotal: number | null;
  readonly purchaseDate: string | null;
  /**
   * The Open Finance operation code Pluggy relays (`PIX`,
   * `TRANSFERENCIA_SALDO_RESERVADO`, …), verbatim. Absent on many rows. Read by
   * rules, never shown as is.
   */
  readonly operationType: string | null;
  /**
   * The institution's raw text, verbatim. Shown only when it differs from
   * `description`; it was identical on every row measured in 2026-12.
   */
  readonly descriptionRaw: string | null;
  /**
   * The last four digits of the card that made a card purchase. Personal data:
   * returned to its owner, never logged.
   */
  readonly cardLastFour: string | null;
  /**
   * From Pluggy's enrichment block, absent on every row measured in 2026-12
   * (ADR-0021). The CNPJ is digits only, like `document`; the CNAE is verbatim.
   */
  readonly merchantBusinessName: string | null;
  readonly merchantCnpj: string | null;
  readonly merchantCnae: string | null;
};

/** A cached transaction plus the category the derivation resolved for it. */
export type DerivedTransaction = Transaction & ResolvedCategory;
