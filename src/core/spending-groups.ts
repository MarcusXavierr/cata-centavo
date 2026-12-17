/**
 * The rules a spending group follows that need no storage and no bank: how
 * its name is compared, and when a new group mostly repeats one already saved.
 */

/**
 * The name two groups may not share: accents and case set aside, whitespace
 * collapsed, so "Délivery " and "delivery" are one name.
 */
export function spendingGroupNameKey(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
}

/** A saved group's rows over the overlap window. */
export type GroupRows = {
  readonly id: string;
  readonly name: string;
  readonly ids: readonly string[];
};

/** The saved group a new match mostly repeats, and by how much. */
export type Overlap = {
  readonly id: string;
  readonly name: string;
  readonly sharedRows: number;
  readonly newRows: number;
  readonly sharedSpentCents: number;
};

/**
 * The saved group sharing the most of `newIds`, when it shares more than half
 * of them; `null` otherwise, and when the new match catches nothing. Exactly
 * half is not a repeat. `spentById` holds what each row spent, 0 when absent.
 */
export function overlapWith(
  newIds: readonly string[],
  existing: readonly GroupRows[],
  spentById: ReadonlyMap<string, number>,
): Overlap | null {
  let best: { readonly group: GroupRows; readonly shared: readonly string[] } | null = null;
  for (const group of existing) {
    const theirs = new Set(group.ids);
    const shared = newIds.filter((id) => theirs.has(id));
    if (best === null || shared.length > best.shared.length) {
      best = { group, shared };
    }
  }
  if (best === null || best.shared.length * 2 <= newIds.length) {
    return null;
  }
  return {
    id: best.group.id,
    name: best.group.name,
    sharedRows: best.shared.length,
    newRows: newIds.length,
    sharedSpentCents: best.shared.reduce((total, id) => total + (spentById.get(id) ?? 0), 0),
  };
}
