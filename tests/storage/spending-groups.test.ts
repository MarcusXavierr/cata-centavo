import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { SpendingGroupFields } from "../../src/core/contracts.ts";
import { spendingGroupNameKey } from "../../src/core/spending-groups.ts";
import { openDatabase, openDatabases } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createSpendingGroupStore } from "../../src/storage/spending-groups.ts";
import { fixedClock } from "../fakes/fixed-clock.ts";

const DELIVERY: SpendingGroupFields = {
  name: "Délivery",
  nameKey: spendingGroupNameKey("Délivery"),
  purpose: "Food brought home",
  matchJson: JSON.stringify({ any: [{ category: "11020000" }] }),
  monthlyLimitCents: 30_000,
};

function onDisk() {
  const dir = mkdtempSync(join(tmpdir(), "cata-spending-groups-"));
  const paths = { cacheDb: join(dir, "cache.db"), dataDb: join(dir, "data.db"), logFile: join(dir, "app.log") };
  return { dir, paths, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function sequentialIds(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `grp_test${String(next)}`;
  };
}

describe("spending group store", () => {
  it("finds a saved group by its folded name, keeps its id across a rename and moves updatedAt", () => {
    const { paths, cleanup } = onDisk();
    const { db } = openDatabases(paths);
    try {
      const clock = fixedClock(new Date("2026-12-15T12:00:00.000Z"));
      const store = createSpendingGroupStore(db, clock, sequentialIds());
      const saved = store.insert(DELIVERY);
      assert.deepEqual(saved, {
        id: "grp_test1",
        name: "Délivery",
        purpose: "Food brought home",
        matchJson: DELIVERY.matchJson,
        monthlyLimitCents: 30_000,
        createdAt: "2026-12-15T12:00:00.000Z",
        updatedAt: "2026-12-15T12:00:00.000Z",
      });
      assert.deepEqual(store.byNameKey(spendingGroupNameKey("DELIVERY ")), saved);

      clock.advance(60_000);
      const renamed = store.update(saved.id, { ...DELIVERY, name: "Delivery", nameKey: "delivery", monthlyLimitCents: null });
      assert.equal(renamed?.id, "grp_test1");
      assert.equal(renamed?.name, "Delivery");
      assert.equal(renamed?.monthlyLimitCents, null);
      assert.equal(renamed?.createdAt, "2026-12-15T12:00:00.000Z");
      assert.equal(renamed?.updatedAt, "2026-12-15T12:01:00.000Z");
      assert.deepEqual(store.byId(saved.id), renamed);
      assert.equal(store.update("grp_missing", DELIVERY), null);

      assert.equal(store.delete(saved.id), 1);
      assert.equal(store.delete(saved.id), 0);
      assert.deepEqual(store.list(), []);
    } finally {
      db.close();
      cleanup();
    }
  });

  it("lists groups by folded name", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    try {
      const store = createSpendingGroupStore(db);
      store.insert({ ...DELIVERY, name: "Uber e 99", nameKey: spendingGroupNameKey("Uber e 99") });
      store.insert({ ...DELIVERY, name: "Carro", nameKey: spendingGroupNameKey("Carro") });
      store.insert(DELIVERY);
      assert.deepEqual(store.list().map(({ name }) => name), ["Carro", "Délivery", "Uber e 99"]);
      assert.match(store.list()[0]?.id ?? "", /^grp_[0-9a-f]{12}$/u);
    } finally {
      db.close();
    }
  });

  it("refuses a second group with the same folded name (the UNIQUE backstop)", () => {
    const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
    try {
      const store = createSpendingGroupStore(db);
      store.insert(DELIVERY);
      assert.throws(() => store.insert({ ...DELIVERY, name: "delivery" }), /UNIQUE/u);
    } finally {
      db.close();
    }
  });

  it("keeps a saved group when cache.db is rebuilt", () => {
    const { paths, cleanup } = onDisk();
    try {
      const first = openDatabases(paths);
      const saved = createSpendingGroupStore(first.db).insert(DELIVERY);
      first.db.exec("PRAGMA main.user_version = 0");
      first.close();

      const reopened = openDatabases(paths);
      try {
        assert.deepEqual(createSpendingGroupStore(reopened.db).list(), [saved]);
      } finally {
        reopened.close();
      }
    } finally {
      cleanup();
    }
  });
});
