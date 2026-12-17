import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { Clock, SpendingGroupStore, StoredSpendingGroup } from "../core/contracts.ts";

const COLUMNS = "id, name, purpose, match_json, monthly_limit_cents, created_at, updated_at";

const INSERT = `
  INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`;

const UPDATE = `
  UPDATE userdata.spending_groups
  SET name = ?, name_key = ?, purpose = ?, match_json = ?, monthly_limit_cents = ?, updated_at = ?
  WHERE id = ?
`;

const systemClock: Clock = { now: () => new Date() };

/** A short opaque id: `grp_` and 12 hex digits. */
export function randomGroupId(): string {
  return `grp_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

/**
 * Builds the local store for saved spending groups. The tools check a name
 * before writing it; the `UNIQUE` constraint on `name_key` is the backstop.
 */
export function createSpendingGroupStore(
  db: DatabaseSync,
  clock: Clock = systemClock,
  newId: () => string = randomGroupId,
): SpendingGroupStore {
  const list = db.prepare(`SELECT ${COLUMNS} FROM userdata.spending_groups ORDER BY name_key`);
  const byId = db.prepare(`SELECT ${COLUMNS} FROM userdata.spending_groups WHERE id = ?`);
  const byNameKey = db.prepare(`SELECT ${COLUMNS} FROM userdata.spending_groups WHERE name_key = ?`);
  const insert = db.prepare(INSERT);
  const update = db.prepare(UPDATE);
  const remove = db.prepare("DELETE FROM userdata.spending_groups WHERE id = ?");
  const one = (statement: ReturnType<DatabaseSync["prepare"]>, value: string): StoredSpendingGroup | null => {
    const row = statement.get(value);
    if (row === undefined) {
      return null;
    }
    return toGroup(row);
  };

  return {
    list: () => list.all().map(toGroup),
    byId: (id) => one(byId, id),
    byNameKey: (nameKey) => one(byNameKey, nameKey),
    insert: (fields) => {
      const id = newId();
      const now = clock.now().toISOString();
      insert.run(id, fields.name, fields.nameKey, fields.purpose, fields.matchJson, fields.monthlyLimitCents, now, now);
      return { id, name: fields.name, purpose: fields.purpose, matchJson: fields.matchJson, monthlyLimitCents: fields.monthlyLimitCents, createdAt: now, updatedAt: now };
    },
    update: (id, fields) => {
      const now = clock.now().toISOString();
      update.run(fields.name, fields.nameKey, fields.purpose, fields.matchJson, fields.monthlyLimitCents, now, id);
      return one(byId, id);
    },
    delete: (id) => Number(remove.run(id).changes),
  };
}

function toGroup(row: Record<string, unknown>): StoredSpendingGroup {
  let monthlyLimitCents: number | null = null;
  if (row["monthly_limit_cents"] !== null) {
    monthlyLimitCents = Number(row["monthly_limit_cents"]);
  }
  return {
    id: String(row["id"]),
    name: String(row["name"]),
    purpose: String(row["purpose"]),
    matchJson: String(row["match_json"]),
    monthlyLimitCents,
    createdAt: String(row["created_at"]),
    updatedAt: String(row["updated_at"]),
  };
}
