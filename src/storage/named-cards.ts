import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { isCardType, matchNamesCard, renameCardInMatchJson, type CardMember, type NamedCard } from "../core/cards.ts";
import type { Clock, NamedCardStore } from "../core/contracts.ts";

const COLUMNS = "id, name, name_key, type, created_at, updated_at";

const systemClock: Clock = { now: () => new Date() };

/** A short opaque id: `card_` and 12 hex digits. */
export function randomCardId(): string {
  return `card_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

type Statement = ReturnType<DatabaseSync["prepare"]>;

type Statements = {
  readonly list: Statement;
  readonly byId: Statement;
  readonly byNameKey: Statement;
  readonly owner: Statement;
  readonly members: Statement;
  readonly insertCard: Statement;
  readonly updateCard: Statement;
  readonly deleteCard: Statement;
  readonly insertMember: Statement;
  readonly deleteMembers: Statement;
  readonly groups: Statement;
  readonly rewriteGroup: Statement;
};

function prepare(db: DatabaseSync): Statements {
  return {
    list: db.prepare(`SELECT ${COLUMNS} FROM userdata.named_cards ORDER BY name_key`),
    byId: db.prepare(`SELECT ${COLUMNS} FROM userdata.named_cards WHERE id = ?`),
    byNameKey: db.prepare(`SELECT ${COLUMNS} FROM userdata.named_cards WHERE name_key = ?`),
    owner: db.prepare(`SELECT c.${COLUMNS.split(", ").join(", c.")} FROM userdata.named_cards c JOIN userdata.named_card_members m ON m.card_id = c.id WHERE m.account_id = ? AND m.last_four = ?`),
    members: db.prepare("SELECT account_id, last_four FROM userdata.named_card_members WHERE card_id = ? ORDER BY account_id, last_four"),
    insertCard: db.prepare("INSERT INTO userdata.named_cards (id, name, name_key, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"),
    updateCard: db.prepare("UPDATE userdata.named_cards SET name = ?, name_key = ?, type = ?, updated_at = ? WHERE id = ?"),
    deleteCard: db.prepare("DELETE FROM userdata.named_cards WHERE id = ?"),
    insertMember: db.prepare("INSERT INTO userdata.named_card_members (account_id, last_four, card_id) VALUES (?, ?, ?)"),
    deleteMembers: db.prepare("DELETE FROM userdata.named_card_members WHERE card_id = ?"),
    groups: db.prepare("SELECT id, name, match_json FROM userdata.spending_groups ORDER BY name_key"),
    rewriteGroup: db.prepare("UPDATE userdata.spending_groups SET match_json = ?, updated_at = ? WHERE id = ?"),
  };
}

/**
 * The cards the user named (ADR-0023). Each write runs in one transaction, so
 * a card, its members and the saved groups that name it never disagree. The
 * tools check names and numbers first; the `UNIQUE` name key and the member
 * primary key are the backstop.
 */
export function createNamedCardStore(db: DatabaseSync, clock: Clock = systemClock, newId: () => string = randomCardId): NamedCardStore {
  const statements = prepare(db);
  const read = (row: Record<string, unknown> | undefined): NamedCard | null => {
    if (row === undefined) {
      return null;
    }
    return cardOf(statements, row);
  };
  const inTransaction = <Result>(work: () => Result): Result => transaction(db, work);

  return {
    list: () => statements.list.all().map((row) => cardOf(statements, row)),
    byId: (id) => read(statements.byId.get(id)),
    byNameKey: (nameKey) => read(statements.byNameKey.get(nameKey)),
    memberOwner: (accountId, lastFour) => read(statements.owner.get(accountId, lastFour)),
    insert: (fields) => inTransaction(() => {
      const id = newId();
      const now = clock.now().toISOString();
      statements.insertCard.run(id, fields.name, fields.nameKey, fields.type, now, now);
      insertMembers(statements, id, fields.members);
      return requireCard(read(statements.byId.get(id)));
    }),
    update: (id, fields) => inTransaction(() => {
      const before = statements.byId.get(id);
      if (before === undefined) {
        return null;
      }
      const now = clock.now().toISOString();
      statements.updateCard.run(fields.name, fields.nameKey, fields.type, now, id);
      const groupsRenamed = renameInGroups(statements, { from: String(before["name_key"]), to: fields.nameKey, now });
      statements.deleteMembers.run(id);
      insertMembers(statements, id, fields.members);
      return { card: requireCard(read(statements.byId.get(id))), groupsRenamed };
    }),
    delete: (id) => inTransaction(() => {
      const card = statements.byId.get(id);
      if (card === undefined) {
        return { deleted: 0, groupsNaming: [] };
      }
      const groupsNaming = groupsNamingCard(statements, { nameKey: String(card["name_key"]), id });
      statements.deleteMembers.run(id);
      return { deleted: Number(statements.deleteCard.run(id).changes), groupsNaming };
    }),
  };
}

function transaction<Result>(db: DatabaseSync, work: () => Result): Result {
  db.exec("BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function insertMembers(statements: Statements, id: string, members: readonly CardMember[]): void {
  for (const member of members) {
    statements.insertMember.run(member.accountId, member.lastFour, id);
  }
}

type Rename = { readonly from: string; readonly to: string; readonly now: string };

/** Rewrites the saved groups whose match names the old key; their names, in name order. */
function renameInGroups(statements: Statements, rename: Rename): readonly string[] {
  if (rename.from === rename.to) {
    return [];
  }
  return statements.groups.all().flatMap((group) => {
    const rewritten = renameCardInMatchJson(String(group["match_json"]), rename.from, rename.to);
    if (rewritten === null) {
      return [];
    }
    statements.rewriteGroup.run(rewritten, rename.now, String(group["id"]));
    return [String(group["name"])];
  });
}

function groupsNamingCard(statements: Statements, card: { readonly nameKey: string; readonly id: string }): readonly string[] {
  return statements.groups.all()
    .filter((group) => matchNamesCard(String(group["match_json"]), card))
    .map((group) => String(group["name"]));
}

function requireCard(card: NamedCard | null): NamedCard {
  if (card === null) {
    throw new Error("a named card written in this transaction could not be read back");
  }
  return card;
}

/** A stored row as a card, with its members. Only the tools write `type`, and they write one of the card types. */
function cardOf(statements: Statements, row: Record<string, unknown>): NamedCard {
  const id = String(row["id"]);
  const type = String(row["type"]);
  if (!isCardType(type)) {
    throw new Error(`named card ${id} has the unknown type ${type}`);
  }
  return {
    id,
    name: String(row["name"]),
    type,
    members: statements.members.all(id).map((member) => ({ accountId: String(member["account_id"]), lastFour: String(member["last_four"]) })),
    createdAt: String(row["created_at"]),
    updatedAt: String(row["updated_at"]),
  };
}
