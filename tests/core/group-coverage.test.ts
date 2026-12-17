import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { connectionFreshness, coveredMonths, cutoffOf, dataFrom } from "../../src/core/group-coverage.ts";
import { account } from "../fakes/fake-bank.ts";
import { derived } from "../fakes/transaction-builder.ts";

const NOW = new Date("2026-12-15T15:00:00.000Z");
const TODAY = "2026-12-15";

function synced(connectionId: string, lastUpdatedAt: string | null) {
  let when: Date | null = null;
  if (lastUpdatedAt !== null) {
    when = new Date(lastUpdatedAt);
  }
  return account(`acc-${connectionId}`, { connectionId, lastUpdatedAt: when });
}

describe("connectionFreshness", () => {
  it("takes the day before the last sync, in São Paulo, as the data-through day", () => {
    const freshness = connectionFreshness([synced("conn-1", "2026-12-15T02:00:00.000Z")], NOW, TODAY);
    assert.deepEqual(freshness.get("conn-1"), {
      connectionId: "conn-1",
      lastUpdatedAt: new Date("2026-12-15T02:00:00.000Z"),
      stale: false,
      reason: null,
      through: "2026-12-13",
    });
  });

  it("caps a sync later than today at today", () => {
    const freshness = connectionFreshness([synced("conn-1", "2026-12-20T15:00:00.000Z")], NOW, TODAY);
    assert.equal(freshness.get("conn-1")?.through, TODAY);
  });

  it("marks a connection that never synced as stale, with no data-through day", () => {
    const freshness = connectionFreshness([synced("conn-1", null)], NOW, TODAY);
    assert.equal(freshness.get("conn-1")?.stale, true);
    assert.equal(freshness.get("conn-1")?.reason, "never synced");
    assert.equal(freshness.get("conn-1")?.through, null);
  });

  it("marks a connection last synced a week ago as stale, with its reason", () => {
    const freshness = connectionFreshness([synced("conn-1", "2026-09-01T12:00:00.000Z"), synced("conn-2", "2026-12-14T12:00:00.000Z")], NOW, TODAY);
    assert.equal(freshness.get("conn-1")?.stale, true);
    assert.match(freshness.get("conn-1")?.reason ?? "", /no sync for 105 days/u);
    assert.equal(freshness.get("conn-2")?.stale, false);
  });
});

describe("dataFrom", () => {
  it("is each connection's first cached day", () => {
    const rows = [
      derived({ id: "a", connectionId: "conn-1", localDate: "2026-03-10" }),
      derived({ id: "b", connectionId: "conn-1", localDate: "2026-01-02" }),
      derived({ id: "c", connectionId: "conn-2", localDate: "2026-10-01" }),
    ];
    assert.deepEqual([...dataFrom(rows)].sort(), [["conn-1", "2026-01-02"], ["conn-2", "2026-10-01"]]);
  });
});

describe("coveredMonths", () => {
  const months = [
    { month: "2026-09", startDate: "2026-09-01", endDate: "2026-09-30" },
    { month: "2026-10", startDate: "2026-10-01", endDate: "2026-10-31" },
    { month: "2026-11", startDate: "2026-11-01", endDate: "2026-11-30" },
  ];
  const freshness = connectionFreshness([synced("fresh", "2026-12-14T12:00:00.000Z"), synced("stale", "2026-08-01T12:00:00.000Z")], NOW, TODAY);

  it("keeps the months every fresh group connection covers from its first day to its data-through day", () => {
    const from = new Map([["fresh", "2026-10-01"]]);
    assert.deepEqual(coveredMonths(months, ["fresh"], freshness, from).map(({ month }) => month), ["2026-10", "2026-11"]);
  });

  it("ignores stale connections", () => {
    const from = new Map([["fresh", "2026-01-01"], ["stale", "2026-10-15"]]);
    assert.deepEqual(coveredMonths(months, ["fresh", "stale"], freshness, from).map(({ month }) => month), ["2026-09", "2026-10", "2026-11"]);
  });

  it("drops a month that ends after a fresh connection's data-through day", () => {
    const early = connectionFreshness([synced("fresh", "2026-11-25T12:00:00.000Z")], new Date("2026-11-26T12:00:00.000Z"), "2026-11-26");
    assert.equal(early.get("fresh")?.through, "2026-11-24");
    assert.deepEqual(coveredMonths(months, ["fresh"], early, new Map([["fresh", "2026-01-01"]])).map(({ month }) => month), ["2026-09", "2026-10"]);
  });

  it("counts every month as covered when the group has no fresh connection", () => {
    assert.equal(coveredMonths(months, ["stale"], freshness, new Map()).length, 3);
    assert.equal(coveredMonths(months, [], freshness, new Map()).length, 3);
  });
});

describe("cutoffOf", () => {
  it("is the oldest data-through day, never after asOf", () => {
    assert.equal(cutoffOf(TODAY, ["2026-12-14", "2026-12-11"]), "2026-12-11");
    assert.equal(cutoffOf("2026-11-30", ["2026-12-14"]), "2026-11-30");
    assert.equal(cutoffOf(TODAY, []), TODAY);
  });
});
