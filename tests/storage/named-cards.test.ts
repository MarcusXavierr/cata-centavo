import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { NamedCardFields } from "../../src/core/contracts.ts";
import { nameKey } from "../../src/core/name-key.ts";
import { normalizeMatch } from "../../src/core/transaction-match.ts";
import { openDatabases } from "../../src/storage/db.ts";
import { createNamedCardStore } from "../../src/storage/named-cards.ts";
import { createSpendingGroupStore } from "../../src/storage/spending-groups.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { fixedClock } from "../fakes/fixed-clock.ts";
import { tx } from "../fakes/transaction-builder.ts";

const ANA: NamedCardFields = {
  name: "Cartão da Ana",
  nameKey: nameKey("Cartão da Ana"),
  type: "adicional",
  members: [{ accountId: "card-a", lastFour: "3333" }, { accountId: "card-a", lastFour: "2222" }],
};

function onDisk() {
  const dir = mkdtempSync(join(tmpdir(), "cata-named-cards-"));
  const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
  return { dir, paths, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function sequentialIds(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `card_00000000000${String(next)}`;
  };
}

function purchase(id: string, lastFour: string | null) {
  return tx({ id, accountId: "card-a", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate: "2026-11-10", occurredAt: "2026-11-10T15:00:00.000Z", cardLastFour: lastFour });
}

const WIDE = { accountIds: ["card-a"], from: "2026-01-01", to: "2026-12-31" };

function groupFields(name: string, match: unknown) {
  return { name, nameKey: nameKey(name), purpose: "p", matchJson: JSON.stringify(match), monthlyLimitCents: null };
}

describe("named card store", () => {
  it("saves a card with its members in order, and finds it by id, by folded name and by member", () => {
    const { paths, cleanup } = onDisk();
    const { db, close } = openDatabases(paths);
    try {
      const store = createNamedCardStore(db, fixedClock(new Date("2026-12-15T12:00:00.000Z")), sequentialIds());
      const saved = store.insert(ANA);
      assert.deepEqual(saved, {
        id: "card_000000000001",
        name: "Cartão da Ana",
        type: "adicional",
        members: [{ accountId: "card-a", lastFour: "2222" }, { accountId: "card-a", lastFour: "3333" }],
        createdAt: "2026-12-15T12:00:00.000Z",
        updatedAt: "2026-12-15T12:00:00.000Z",
      });
      assert.deepEqual(store.byId(saved.id), saved);
      assert.deepEqual(store.byNameKey("cartao da ana"), saved);
      assert.deepEqual(store.memberOwner("card-a", "3333"), saved);
      assert.equal(store.memberOwner("card-a", "1111"), null);
      assert.equal(store.byId("card_ffffffffffff"), null);
      assert.deepEqual(store.list(), [saved]);
    } finally {
      close();
      cleanup();
    }
  });

  it("keeps the names through a cache rebuild, and the card condition catches freshly cached rows", () => {
    const { paths, cleanup } = onDisk();
    try {
      const first = openDatabases(paths);
      const saved = createNamedCardStore(first.db).insert(ANA);
      first.close();
      rmSync(paths.cacheDb);

      const second = openDatabases(paths);
      try {
        assert.deepEqual(createNamedCardStore(second.db).byId(saved.id), saved);
        const transactions = createTransactionStore(second.db, fakeLogger());
        transactions.replaceAccount("card-a", "conn-1", [purchase("ana", "2222"), purchase("own-card", "1111"), purchase("x", "3333")], null);
        const byName = transactions.query({ ...WIDE, match: normalizeMatch({ any: [{ card: "CARTAO DA ANA" }] }) });
        const byId = transactions.query({ ...WIDE, match: normalizeMatch({ any: [{ cardId: saved.id }] }) });
        assert.deepEqual(byName.map((row) => row.id).sort(), ["ana", "x"]);
        assert.deepEqual(byId.map((row) => row.id).sort(), ["ana", "x"]);
      } finally {
        second.close();
      }
    } finally {
      cleanup();
    }
  });

  it("refuses a card number another card owns, even below the tools", () => {
    const { paths, cleanup } = onDisk();
    const { db, close } = openDatabases(paths);
    try {
      const store = createNamedCardStore(db, undefined, sequentialIds());
      store.insert(ANA);
      assert.throws(() => store.insert({ ...ANA, name: "Bia", nameKey: "bia" }), /UNIQUE|PRIMARY KEY/u);
      assert.equal(store.byNameKey("bia"), null);
    } finally {
      close();
      cleanup();
    }
  });

  it("deletes a card with its members, so another card can take the number, and names the groups still using it", () => {
    const { paths, cleanup } = onDisk();
    const { db, close } = openDatabases(paths);
    try {
      const store = createNamedCardStore(db, undefined, sequentialIds());
      const groups = createSpendingGroupStore(db);
      const saved = store.insert(ANA);
      groups.insert(groupFields("Ana por nome", { any: [{ card: "cartao da ana" }] }));
      groups.insert(groupFields("Ana por id", { any: [{ regex: "x" }], exclude: [{ cardId: saved.id }] }));
      groups.insert(groupFields("Outro", { any: [{ regex: "ana" }] }));

      assert.deepEqual(store.delete(saved.id), { deleted: 1, groupsNaming: ["Ana por id", "Ana por nome"] });
      assert.equal(store.memberOwner("card-a", "2222"), null);
      assert.equal(store.insert({ ...ANA, name: "Bia", nameKey: "bia" }).members.length, 2);
      assert.deepEqual(store.delete("card_ffffffffffff"), { deleted: 0, groupsNaming: [] });
    } finally {
      close();
      cleanup();
    }
  });

  it("renames by rewriting only the groups that name the old key, bumping their updatedAt, and leaves id references alone", () => {
    const { paths, cleanup } = onDisk();
    const { db, close } = openDatabases(paths);
    try {
      const clock = fixedClock(new Date("2026-12-15T12:00:00.000Z"));
      const store = createNamedCardStore(db, clock, sequentialIds());
      const groups = createSpendingGroupStore(db, clock);
      const saved = store.insert(ANA);
      const byName = groups.insert(groupFields("Ana", { any: [{ card: "cartao da ana" }] }));
      const byId = groups.insert(groupFields("Ana id", { any: [{ cardId: saved.id }] }));
      const other = groups.insert(groupFields("Outro", { any: [{ regex: "ana" }] }));
      clock.advance(60_000);

      const renamed = store.update(saved.id, { ...ANA, name: "Cartão da Bia", nameKey: "cartao da bia", members: [{ accountId: "card-a", lastFour: "4444" }] });

      assert.deepEqual(renamed?.groupsRenamed, ["Ana"]);
      assert.deepEqual(renamed?.card, { ...saved, name: "Cartão da Bia", members: [{ accountId: "card-a", lastFour: "4444" }], updatedAt: "2026-12-15T12:01:00.000Z" });
      assert.deepEqual(groups.byId(byName.id), { ...byName, matchJson: JSON.stringify({ any: [{ card: "cartao da bia" }] }), updatedAt: "2026-12-15T12:01:00.000Z" });
      assert.deepEqual(groups.byId(byId.id), byId);
      assert.deepEqual(groups.byId(other.id), other);
      assert.equal(store.memberOwner("card-a", "2222"), null);
      assert.equal(store.update("card_ffffffffffff", ANA), null);
    } finally {
      close();
      cleanup();
    }
  });

  it("rolls back the card and the groups together when the update fails midway", () => {
    const { paths, cleanup } = onDisk();
    const { db, close } = openDatabases(paths);
    try {
      const store = createNamedCardStore(db, undefined, sequentialIds());
      const groups = createSpendingGroupStore(db);
      const saved = store.insert(ANA);
      store.insert({ name: "Bia", nameKey: "bia", type: "virtual", members: [{ accountId: "card-a", lastFour: "9999" }] });
      const group = groups.insert(groupFields("Ana", { any: [{ card: "cartao da ana" }] }));

      assert.throws(() => store.update(saved.id, { ...ANA, name: "Nova", nameKey: "nova", members: [{ accountId: "card-a", lastFour: "9999" }] }), /UNIQUE|PRIMARY KEY/u);

      assert.deepEqual(store.byId(saved.id), saved);
      assert.deepEqual(groups.byId(group.id), group);
    } finally {
      close();
      cleanup();
    }
  });
});
