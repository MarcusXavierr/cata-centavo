import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { FlaggedTransaction } from "../../src/core/contracts.ts";
import { previewDiagnostics, NEAR_MISS_ROWS, TOP_COUNTERPARTIES } from "../../src/core/match-preview.ts";
import { conditionLayout, type TransactionMatch } from "../../src/core/transaction-match.ts";
import { derived } from "../fakes/transaction-builder.ts";

const TODAY = "2026-12-20";

/** Rule 0: the delivery subcategory. Rule 1: iFood paid by PIX. Exclude 0: iFood Mercado. */
const MATCH: TransactionMatch = {
  any: [{ category: "11020000" }, { regex: "ifood", paymentMethod: "PIX" }],
  exclude: [{ text: "IFOOD MERCADO" }],
};
const LAYOUT = conditionLayout(MATCH);

function flagged(id: string, amountCents: number, flags: readonly boolean[], fields: Parameters<typeof derived>[0] = {}): FlaggedTransaction {
  return { row: derived({ id, amountCents, localDate: "2026-11-10", ...fields }), flags };
}

describe("previewDiagnostics", () => {
  it("counts each rule over the rows that survived the excludes, a row caught twice in both", () => {
    const diagnostics = previewDiagnostics({
      layout: LAYOUT,
      today: TODAY,
      flagged: [
        flagged("delivery", -3_000, [true, false, false, false]),
        flagged("both", -2_000, [true, true, true, false]),
        flagged("pix", -1_000, [false, true, true, false]),
        flagged("mercado", -8_000, [true, false, false, true]),
      ],
    });
    assert.deepEqual(diagnostics.rules, [{ rule: 0, count: 2, spentCents: 5_000 }, { rule: 1, count: 2, spentCents: 3_000 }]);
    assert.deepEqual(diagnostics.excludes, [{ exclude: 0, removed: 1, spentCents: 8_000 }]);
  });

  it("lists rows caught and then excluded as excluded near misses, with the excludes that removed them", () => {
    const diagnostics = previewDiagnostics({
      layout: LAYOUT,
      today: TODAY,
      flagged: [
        flagged("mercado-small", -2_000, [true, false, false, true]),
        flagged("mercado-big", -8_000, [true, false, false, true]),
        flagged("kept", -1_000, [true, false, false, false]),
      ],
    });
    assert.deepEqual(diagnostics.nearMisses.excluded, {
      count: 2,
      spentCents: 10_000,
      rows: [{ row: diagnostics.nearMisses.excluded.rows[0]?.row, excludedBy: [0] }, { row: diagnostics.nearMisses.excluded.rows[1]?.row, excludedBy: [0] }],
    });
    assert.deepEqual(diagnostics.nearMisses.excluded.rows.map(({ row }) => row.id), ["mercado-big", "mercado-small"]);
  });

  it("lists a row that meets part of a multi-condition rule as partial only when no rule caught it", () => {
    const diagnostics = previewDiagnostics({
      layout: LAYOUT,
      today: TODAY,
      flagged: [
        flagged("card-ifood", -4_500, [false, true, false, false]),
        flagged("caught-anyway", -3_000, [true, true, false, false]),
      ],
    });
    assert.equal(diagnostics.nearMisses.partial.count, 1);
    assert.equal(diagnostics.nearMisses.partial.spentCents, 4_500);
    assert.deepEqual(diagnostics.nearMisses.partial.rows.map(({ row, partialOf }) => ({ id: row.id, partialOf })), [
      { id: "card-ifood", partialOf: [{ rule: 1, missing: ["paymentMethod"] }] },
    ]);
  });

  it("does not list an excluded row as partial", () => {
    const diagnostics = previewDiagnostics({ layout: LAYOUT, today: TODAY, flagged: [flagged("x", -1_000, [true, true, false, true])] });
    assert.equal(diagnostics.nearMisses.partial.count, 0);
    assert.equal(diagnostics.nearMisses.excluded.count, 1);
  });

  it("caps each near-miss block, largest first and ties by id, while count and spent cover every row", () => {
    const rows = Array.from({ length: NEAR_MISS_ROWS + 1 }, (_unused, index) => flagged(`p-${String(index).padStart(2, "0")}`, -(1_000 + (index % 3)), [false, true, false, false]));
    const diagnostics = previewDiagnostics({ layout: LAYOUT, today: TODAY, flagged: rows });
    const partial = diagnostics.nearMisses.partial;
    assert.equal(NEAR_MISS_ROWS, 20);
    assert.equal(partial.count, 21);
    assert.equal(partial.spentCents, rows.reduce((sum, { row }) => sum - row.amountCents, 0));
    assert.equal(partial.rows.length, 20);
    const ids = partial.rows.map(({ row }) => row.id);
    assert.deepEqual(ids.slice(0, 7), ["p-02", "p-05", "p-08", "p-11", "p-14", "p-17", "p-20"]);
    assert.equal(ids.includes("p-18"), false);
  });

  it("counts a refund inside the match against spending and leaves future instalments out of it, as the totals do", () => {
    const diagnostics = previewDiagnostics({
      layout: LAYOUT,
      today: TODAY,
      flagged: [
        flagged("buy", -5_000, [true, false, false, false]),
        flagged("refund", 1_000, [true, false, false, false]),
        flagged("future", -2_000, [true, false, false, false], { localDate: "2026-12-28" }),
      ],
    });
    assert.deepEqual(diagnostics.rules[0], { rule: 0, count: 3, spentCents: 5_000 });
  });

  it("ranks counterparties by document when there is one and by description otherwise, top ten by spending", () => {
    const flaggedRows: FlaggedTransaction[] = [
      flagged("pix-1", -6_000, [false, true, true, false], { document: "55555555000155", counterpartyName: "IFOOD LTDA" }),
      flagged("pix-2", -1_000, [false, true, true, false], { document: "55555555000155", counterpartyName: "IFOOD.COM" }),
      ...Array.from({ length: 11 }, (_unused, index) => flagged(`m-${String(index)}`, -(100 + index), [true, false, false, false], { descriptionNorm: `LOJA ${String(index).padStart(2, "0")}` })),
      flagged("tie-b", -500, [true, false, false, false], { descriptionNorm: "B TIE" }),
      flagged("tie-a", -500, [true, false, false, false], { descriptionNorm: "A TIE" }),
      flagged("removed", -90_000, [true, false, false, true], { descriptionNorm: "IFOOD MERCADO" }),
    ];
    const top = previewDiagnostics({ layout: LAYOUT, today: TODAY, flagged: flaggedRows }).topCounterparties;
    assert.equal(TOP_COUNTERPARTIES, 10);
    assert.equal(top.length, 10);
    assert.deepEqual(top[0], { key: "55555555000155", kind: "document", name: "IFOOD.COM", count: 2, spentCents: 7_000 });
    assert.deepEqual(top.slice(1, 4), [
      { key: "A TIE", kind: "description", name: null, count: 1, spentCents: 500 },
      { key: "B TIE", kind: "description", name: null, count: 1, spentCents: 500 },
      { key: "LOJA 10", kind: "description", name: null, count: 1, spentCents: 110 },
    ]);
    assert.equal(top.some((entry) => entry.key === "IFOOD MERCADO"), false);
  });

  it("reports a rule and an exclude that caught nothing with zero counts", () => {
    const diagnostics = previewDiagnostics({ layout: LAYOUT, today: TODAY, flagged: [] });
    assert.deepEqual(diagnostics.rules, [{ rule: 0, count: 0, spentCents: 0 }, { rule: 1, count: 0, spentCents: 0 }]);
    assert.deepEqual(diagnostics.excludes, [{ exclude: 0, removed: 0, spentCents: 0 }]);
    assert.deepEqual(diagnostics.nearMisses.excluded, { count: 0, spentCents: 0, rows: [] });
    assert.deepEqual(diagnostics.topCounterparties, []);
  });
});
