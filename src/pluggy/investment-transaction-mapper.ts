import type { Connection } from "../core/contracts.ts";
import {
  INVESTMENT_MOVEMENT_TYPES,
  type InvestmentHistory,
  type InvestmentMovement,
  type InvestmentMovementType,
} from "../core/investment-movement.ts";
import { ResponseShapeError } from "./errors.ts";
import type { WireInvestmentTransaction } from "./investment-transaction-wire.ts";
import { isFullyWithdrawn, utcDayOf } from "./mapper.ts";
import { toCents } from "./money.ts";
import type { WireInvestment } from "./wire.ts";

/**
 * Where Pluggy's movement vocabulary stops. Pluggy spells types in upper case,
 * reports "no fee" as `0` as often as `null`, calls the gross `amount`, and
 * leaves the position id out of the row. Nothing past this file knows any of it.
 */
export function toInvestmentMovement(row: WireInvestmentTransaction): InvestmentMovement {
  return {
    id: row.id,
    date: utcDayOf(row.date, "investment transaction date"),
    type: toMovementType(row.type),
    grossCents: toCents(row.amount),
    netCents: toNullableCents(row.netAmount),
    incomeTaxCents: feeCents(row.expenses?.incomeTax ?? null),
    iofCents: feeCents(row.expenses?.iof ?? null),
    description: row.description,
  };
}

/** A position and its movements. `withdrawn` uses the same rule `getInvestments` hides by. */
export function toInvestmentHistory(
  position: WireInvestment,
  connection: Connection,
  movements: readonly WireInvestmentTransaction[],
): InvestmentHistory {
  return {
    id: position.id,
    connectionId: connection.id,
    institution: connection.institution,
    name: position.name,
    type: position.type,
    subtype: position.subtype ?? null,
    currency: position.currencyCode,
    withdrawn: isFullyWithdrawn(position),
    movements: movements.map(toInvestmentMovement),
  };
}

const TYPE_BY_WIRE: ReadonlyMap<string | null, InvestmentMovementType> = new Map([
  ["BUY", INVESTMENT_MOVEMENT_TYPES.buy],
  ["SELL", INVESTMENT_MOVEMENT_TYPES.sell],
  ["TAX", INVESTMENT_MOVEMENT_TYPES.tax],
  ["TRANSFER", INVESTMENT_MOVEMENT_TYPES.transfer],
]);

function toMovementType(type: string | null): InvestmentMovementType {
  const mapped = TYPE_BY_WIRE.get(type);
  if (mapped === undefined) {
    throw new ResponseShapeError(`Pluggy returned an unrecognised investment transaction type: ${String(type)}`);
  }
  return mapped;
}

function toNullableCents(value: number | null): number | null {
  if (value === null) {
    return null;
  }
  return toCents(value);
}

/** A fee of zero is no fee: the probe found `iof: 0` far more often than `null`. */
function feeCents(value: number | null): number | null {
  if (value === null || value === 0) {
    return null;
  }
  return toCents(value);
}
