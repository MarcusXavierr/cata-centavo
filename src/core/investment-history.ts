import type { UnavailableConnection } from "./accounts.ts";
import type { Bank, BankFailure } from "./contracts.ts";
import {
  INVESTMENT_MOVEMENT_TYPE_ORDER,
  type InvestmentHistory,
  type InvestmentMovement,
  type InvestmentMovementType,
} from "./investment-movement.ts";

/** Positions collected across selected connections and any failed requests. */
export type CollectedInvestmentHistory = {
  readonly positions: readonly InvestmentHistory[];
  readonly unavailable: readonly UnavailableConnection[];
};

/** A movement next to the position it belongs to. */
export type PositionedMovement = {
  readonly movement: InvestmentMovement;
  readonly position: InvestmentHistory;
};

/** What the movements are filtered by. `null` leaves that side open. Both bounds are inclusive. */
export type MovementFilter = {
  readonly from: string | null;
  readonly to: string | null;
  readonly type: InvestmentMovementType | null;
};

/** Where a movement sits in the list order: date descending, then position id, then movement id. */
export type MovementKey = {
  readonly date: string;
  readonly positionId: string;
  readonly id: string;
};

/** One (currency, type) group. `netCents` is `null` when any movement lacked a net; `netMissing` counts them. */
export type MovementTotal = {
  readonly currency: string;
  readonly type: InvestmentMovementType;
  readonly count: number;
  readonly grossCents: number;
  readonly incomeTaxCents: number;
  readonly iofCents: number;
  readonly netCents: number | null;
  readonly netMissing: number;
};

/** Collects histories concurrently. One failed connection is reported, never counted as empty. */
export async function collectInvestmentHistory(
  bank: Bank,
  connectionIds: readonly string[],
  toFailure: (error: unknown) => BankFailure,
): Promise<CollectedInvestmentHistory> {
  const settled = await Promise.allSettled(connectionIds.map((connectionId) => bank.getInvestmentHistory(connectionId)));
  const positions: InvestmentHistory[] = [];
  const unavailable: UnavailableConnection[] = [];

  for (const [index, result] of settled.entries()) {
    if (result.status === "rejected") {
      unavailable.push({ connectionId: connectionIds[index]!, ...toFailure(result.reason) });
      continue;
    }
    positions.push(...result.value);
  }

  return { positions, unavailable };
}

/** Every movement paired with its position. */
export function flattenMovements(positions: readonly InvestmentHistory[]): PositionedMovement[] {
  return positions.flatMap((position) => position.movements.map((movement) => ({ movement, position })));
}

/** The movements inside the range and of the type, when given. */
export function filterMovements(movements: readonly PositionedMovement[], filter: MovementFilter): PositionedMovement[] {
  return movements.filter(({ movement }) => {
    // Stryker disable next-line ConditionalExpression: a string compared with null is never less, so the null check only narrows the type
    if (filter.from !== null && movement.date < filter.from) {
      return false;
    }
    // Stryker disable next-line ConditionalExpression: a string compared with null is never greater, so the null check only narrows the type
    if (filter.to !== null && movement.date > filter.to) {
      return false;
    }
    return filter.type === null || movement.type === filter.type;
  });
}

/** The list key of a positioned movement. */
export function movementKey({ movement, position }: PositionedMovement): MovementKey {
  return { date: movement.date, positionId: position.id, id: movement.id };
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/** Newest first, then position id, then movement id, so the order is total and a cursor can resume it. */
export function compareMovements(left: MovementKey, right: MovementKey): number {
  return compareText(right.date, left.date) || compareText(left.positionId, right.positionId) || compareText(left.id, right.id);
}

type MutableTotal = { -readonly [Key in keyof MovementTotal]: MovementTotal[Key] };

function emptyTotal(currency: string, type: InvestmentMovementType): MutableTotal {
  return { currency, type, count: 0, grossCents: 0, incomeTaxCents: 0, iofCents: 0, netCents: 0, netMissing: 0 };
}

function addMovement(total: MutableTotal, movement: InvestmentMovement): void {
  total.count += 1;
  total.grossCents += movement.grossCents;
  total.incomeTaxCents += movement.incomeTaxCents ?? 0;
  total.iofCents += movement.iofCents ?? 0;
  if (movement.netCents === null) {
    total.netMissing += 1;
  } else {
    total.netCents = (total.netCents ?? 0) + movement.netCents;
  }
}

function compareTotals(left: MovementTotal, right: MovementTotal): number {
  return compareText(left.currency, right.currency)
    || INVESTMENT_MOVEMENT_TYPE_ORDER.indexOf(left.type) - INVESTMENT_MOVEMENT_TYPE_ORDER.indexOf(right.type);
}

/**
 * Totals per currency and type over every movement given. A net is never
 * derived from gross and fees: when one movement lacks it, the group has none.
 */
export function summarizeMovements(movements: readonly PositionedMovement[]): readonly MovementTotal[] {
  const groups = new Map<string, MutableTotal>();
  for (const { movement, position } of movements) {
    const key = JSON.stringify([position.currency, movement.type]);
    const total = groups.get(key) ?? emptyTotal(position.currency, movement.type);
    addMovement(total, movement);
    groups.set(key, total);
  }

  return [...groups.values()]
    .map((total) => {
      if (total.netMissing > 0) {
        return { ...total, netCents: null };
      }
      return total;
    })
    .sort(compareTotals);
}

/** Positions the bank reports no movement for at all, by connection, name and id. */
export function positionsWithoutHistory(positions: readonly InvestmentHistory[]): readonly InvestmentHistory[] {
  return positions
    .filter((position) => position.movements.length === 0)
    .sort(
      (left, right) =>
        compareText(left.connectionId, right.connectionId) || compareText(left.name, right.name) || compareText(left.id, right.id),
    );
}
