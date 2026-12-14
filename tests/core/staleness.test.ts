import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { STALE_AFTER_DAYS, staleness } from "../../src/core/staleness.ts";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const DAY = 86_400_000;

function before(milliseconds: number): Date {
  return new Date(NOW.getTime() - milliseconds);
}

describe("staleness", () => {
  it("goes stale after seven days", () => {
    assert.equal(STALE_AFTER_DAYS, 7);
  });

  const cases: readonly {
    readonly why: string;
    readonly lastUpdatedAt: Date | null;
    readonly expected: { readonly stale: boolean; readonly reason: string | null };
  }[] = [
    { why: "a connection that never synced", lastUpdatedAt: null, expected: { stale: true, reason: "never synced" } },
    { why: "exactly seven days", lastUpdatedAt: before(7 * DAY), expected: { stale: true, reason: "no sync for 7 days (stale after 7)" } },
    { why: "seven days minus a millisecond", lastUpdatedAt: before(7 * DAY - 1), expected: { stale: false, reason: null } },
    { why: "one day", lastUpdatedAt: before(DAY), expected: { stale: false, reason: null } },
    { why: "ninety days", lastUpdatedAt: before(90 * DAY), expected: { stale: true, reason: "no sync for 90 days (stale after 7)" } },
    { why: "eight and a half days, floored", lastUpdatedAt: before(8.5 * DAY), expected: { stale: true, reason: "no sync for 8 days (stale after 7)" } },
    { why: "a sync stamped after now", lastUpdatedAt: before(-DAY), expected: { stale: false, reason: null } },
  ];

  for (const { why, lastUpdatedAt, expected } of cases) {
    it(`judges ${why}`, () => {
      assert.deepEqual(staleness(lastUpdatedAt, NOW), expected);
    });
  }
});
