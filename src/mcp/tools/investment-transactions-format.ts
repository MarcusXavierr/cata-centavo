import type { InvestmentHistory } from "../../core/investment-movement.ts";
import type { MovementTotal, PositionedMovement } from "../../core/investment-history.ts";
import { prune, toDecimal } from "../format.ts";

function toNullableDecimal(cents: number | null): string | null {
  if (cents === null) {
    return null;
  }
  return toDecimal(cents);
}

/** One movement row. An absent `net`, fee or description means the bank did not report it. */
export function formatMovement({ movement, position }: PositionedMovement): unknown {
  return prune({
    id: movement.id,
    date: movement.date,
    type: movement.type,
    gross: toDecimal(movement.grossCents),
    net: toNullableDecimal(movement.netCents),
    incomeTax: toNullableDecimal(movement.incomeTaxCents),
    iof: toNullableDecimal(movement.iofCents),
    description: movement.description,
    currency: position.currency,
    positionId: position.id,
    positionName: position.name,
    positionType: position.type,
    subtype: position.subtype,
    connectionId: position.connectionId,
    institution: position.institution,
  });
}

/** One (currency, type) total. `net` appears only when every movement reported one, `netMissing` otherwise. */
export function formatTotal(total: MovementTotal): unknown {
  let netMissing: number | null = null;
  if (total.netMissing > 0) {
    netMissing = total.netMissing;
  }
  return prune({
    currency: total.currency,
    type: total.type,
    count: total.count,
    gross: toDecimal(total.grossCents),
    incomeTax: toDecimal(total.incomeTaxCents),
    iof: toDecimal(total.iofCents),
    net: toNullableDecimal(total.netCents),
    netMissing,
  });
}

/** A position the bank sends no history for. `withdrawn` appears only on fully withdrawn ones. */
export function formatNoHistory(position: InvestmentHistory): unknown {
  let withdrawn: true | null = null;
  if (position.withdrawn) {
    withdrawn = true;
  }
  return prune({
    positionId: position.id,
    name: position.name,
    type: position.type,
    subtype: position.subtype,
    connectionId: position.connectionId,
    institution: position.institution,
    withdrawn,
  });
}
