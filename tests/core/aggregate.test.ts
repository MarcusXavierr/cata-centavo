import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { aggregate, GROUP_BY, groupLimit, groupName, groupRows, type CountedTransaction, type TransactionGroup } from "../../src/core/aggregate.ts";
import type { CategorySource } from "../../src/core/category-source.ts";
import { subcategoryGaps } from "../../src/core/subcategory-coverage.ts";
import { CATEGORIES } from "../../src/core/category.ts";
import { TAXONOMY } from "../../src/core/taxonomy-tree.ts";
import { derived } from "../fakes/transaction-builder.ts";

const TODAY = "2026-06-30";

function groupKey(group: TransactionGroup): string | null | undefined {
  if (group.kind === "others") {
    return undefined;
  }
  return group.key;
}

describe("aggregate", () => {
  it("rolls children up into their top-level parent", () => {
    const result = aggregate([derived({ categoryId: "200100000", amountCents: -5_000 })], TODAY);

    assert.deepEqual(result.groups.map((group) => groupKey(group)), ["20000000"]);
  });

  it("does not count paying the card bill as spending or income", () => {
    const result = aggregate([
      derived({ id: "purchase", accountType: "CREDIT", categoryId: "11000000", amountCents: -10_000 }),
      { ...derived({ id: "payment-out", accountType: "BANK", categoryId: "05100000", amountCents: -10_000 }), billPayment: true },
      { ...derived({ id: "payment-in", accountType: "CREDIT", categoryId: "05100000", amountCents: 10_000 }), billPayment: true },
    ], TODAY);

    assert.equal(result.spentCents, 10_000);
    assert.equal(result.receivedCents, 0);
  });

  it("does not count a transfer between your own accounts as spending", () => {
    assert.equal(aggregate([derived({ categoryId: "04000000", amountCents: -50_000 })], TODAY).spentCents, 0);
  });

  it("still lists an excluded transfer as a group", () => {
    const result = aggregate([derived({ categoryId: "05100000", amountCents: -10_000 })], TODAY);

    assert.deepEqual(result.groups.map((group) => groupKey(group)), ["05000000"]);
  });

  it("counts a payment to another person as spending", () => {
    assert.equal(aggregate([derived({ categoryId: "05020000", amountCents: -30_000 })], TODAY).spentCents, 30_000);
  });

  const FUTURE_CASES: readonly {
    readonly name: string;
    readonly localDate: string;
    readonly spent: number;
    readonly upcoming: number;
    readonly upcomingCents: number;
  }[] = [
    { name: "yesterday counts as spent", localDate: "2026-06-29", spent: 20_000, upcoming: 0, upcomingCents: 0 },
    { name: "today counts as spent", localDate: "2026-06-30", spent: 20_000, upcoming: 0, upcomingCents: 0 },
    { name: "tomorrow counts as upcoming", localDate: "2026-07-01", spent: 0, upcoming: 1, upcomingCents: -20_000 },
    { name: "a far future instalment counts as upcoming", localDate: "2026-10-01", spent: 0, upcoming: 1, upcomingCents: -20_000 },
  ];

  for (const { name, localDate, spent, upcoming, upcomingCents } of FUTURE_CASES) {
    it(`splits future rows at today, inclusive: ${name}`, () => {
      const result = aggregate([derived({ localDate, amountCents: -20_000 })], TODAY);

      assert.equal(result.spentCents, spent);
      assert.equal(result.upcoming.count, upcoming);
      assert.equal(result.upcoming.totalCents, upcomingCents);
    });
  }

  it("keeps the upcoming total signed, and sums it across rows", () => {
    const result = aggregate([
      derived({ id: "a", localDate: "2026-07-01", amountCents: -20_000 }),
      derived({ id: "b", localDate: "2026-08-01", amountCents: -30_000 }),
    ], TODAY);

    assert.equal(result.upcoming.count, 2);
    assert.equal(result.upcoming.totalCents, -50_000);
  });

  it("counts the rows behind each group total", () => {
    const result = aggregate([
      derived({ id: "a", categoryId: "11000000", amountCents: -1_000 }),
      derived({ id: "b", categoryId: "11000000", amountCents: -2_000 }),
      derived({ id: "c", categoryId: "01000000", amountCents: 9_000 }),
    ], TODAY);

    const byCategory = new Map(result.groups.map((group) => [groupKey(group), group]));
    assert.equal(byCategory.get("11000000")?.count, 2);
    assert.equal(byCategory.get("11000000")?.totalCents, -3_000);
    assert.equal(byCategory.get("01000000")?.count, 1);
  });

  it("reports spent and received as magnitudes, not signed", () => {
    const result = aggregate([
      derived({ id: "out", amountCents: -10_000 }),
      derived({ id: "in", categoryId: "01000000", amountCents: 30_000 }),
    ], TODAY);

    assert.equal(result.spentCents, 10_000);
    assert.equal(result.receivedCents, 30_000);
  });

  it("keeps a group total signed so a refund nets against a purchase", () => {
    const result = aggregate([
      derived({ id: "buy", amountCents: -10_000 }),
      derived({ id: "refund", amountCents: 4_000 }),
    ], TODAY);

    assert.equal(result.groups[0]?.totalCents, -6_000);
  });

  it("takes the ten largest ids by absolute amount as the sample", () => {
    const rows = Array.from({ length: 15 }, (_, index) => derived({ id: `t-${index}`, amountCents: -(index + 1) * 100 }));
    const group = aggregate(rows, TODAY).groups[0];

    assert.equal(group?.sampleIds.length, 10);
    assert.equal(group?.sampleIds[0], "t-14");
  });

  it("groups an uncategorized row separately from Other", () => {
    const result = aggregate([
      derived({ id: "none", categoryId: null, amountCents: -100 }),
      derived({ id: "other", categoryId: "99999999", amountCents: -200 }),
    ], TODAY);

    assert.equal(result.groups.length, 2);
    assert.ok(result.groups.some((group) => groupKey(group) === null));
  });

  it("groups a row nothing could categorize without dropping its amount", () => {
    const result = aggregate([derived({ categoryId: "88888888", category: null, categorySrc: null, amountCents: -7_000 })], TODAY);

    assert.deepEqual(result.groups.map((group) => groupKey(group)), [null]);
    assert.equal(result.groups[0]?.totalCents, -7_000);
    assert.equal(result.spentCents, 7_000);
  });

  it("returns zeroes rather than failing on an empty set", () => {
    const result = aggregate([], TODAY);

    assert.deepEqual(result.groups, []);
    assert.equal(result.spentCents, 0);
  });

  it("orders groups by absolute total, largest first", () => {
    const result = aggregate([
      derived({ id: "small", categoryId: "11000000", amountCents: -100 }),
      derived({ id: "big", categoryId: "09000000", amountCents: -900 }),
    ], TODAY);

    assert.deepEqual(result.groups.map((group) => groupKey(group)), ["09000000", "11000000"]);
  });

  it("splits each group into spent and received with the same rule as the totals", () => {
    const result = aggregate([
      derived({ id: "buy", categoryId: "11000000", amountCents: -10_000 }),
      derived({ id: "refund", categoryId: "11000000", amountCents: 4_000 }),
      derived({ id: "own", categoryId: "04000000", amountCents: -50_000 }),
      { ...derived({ id: "bill", categoryId: "05100000", amountCents: -20_000 }), billPayment: true },
      derived({ id: "later", categoryId: "11000000", localDate: "2026-07-10", amountCents: -3_000 }),
    ], TODAY);

    const money = new Map(result.groups.map((group) => [groupKey(group), [group.spentCents, group.receivedCents, group.totalCents, group.count]]));
    assert.deepEqual(money.get("11000000"), [10_000, 4_000, -9_000, 3]);
    assert.deepEqual(money.get("04000000"), [0, 0, -50_000, 1]);
    assert.deepEqual(money.get("05000000"), [0, 0, -20_000, 1]);
  });

  const KEY_CASES: readonly {
    readonly name: string;
    readonly groupBy: (typeof GROUP_BY)[keyof typeof GROUP_BY];
    readonly rows: readonly ReturnType<typeof derived>[];
    readonly keys: readonly (string | null)[];
  }[] = [
    {
      name: "month keys on the Sao Paulo day's year and month, in calendar order",
      groupBy: GROUP_BY.month,
      rows: [derived({ id: "b", localDate: "2026-03-31", amountCents: -100 }), derived({ id: "a", localDate: "2026-01-01", amountCents: -900 }), derived({ id: "c", localDate: "2026-03-01" })],
      keys: ["2026-01", "2026-03"],
    },
    {
      name: "merchant keys on the normalized description, largest spending first",
      groupBy: GROUP_BY.merchant,
      rows: [derived({ id: "a", descriptionNorm: "UBER", amountCents: -100 }), derived({ id: "b", descriptionNorm: "IFOOD", amountCents: -900 }), derived({ id: "c", descriptionNorm: "SALARIO", amountCents: 99_000 })],
      keys: ["IFOOD", "UBER", "SALARIO"],
    },
    {
      name: "counterparty keys on the document, with no document as its own null group",
      groupBy: GROUP_BY.counterparty,
      rows: [derived({ id: "a", document: null, amountCents: -100 }), derived({ id: "b", document: "12345678000190", amountCents: -900 })],
      keys: ["12345678000190", null],
    },
    {
      name: "account keys on the account id",
      groupBy: GROUP_BY.account,
      rows: [derived({ id: "a", accountId: "acc-2", amountCents: -900 }), derived({ id: "b", accountId: "acc-1", amountCents: -100 })],
      keys: ["acc-2", "acc-1"],
    },
    {
      name: "spending ties are broken by key",
      groupBy: GROUP_BY.merchant,
      rows: [derived({ id: "a", descriptionNorm: "ZETA", amountCents: -100 }), derived({ id: "b", descriptionNorm: "ALFA", amountCents: -100 })],
      keys: ["ALFA", "ZETA"],
    },
  ];

  for (const { name, groupBy, rows, keys } of KEY_CASES) {
    it(`groups by axis: ${name}`, () => {
      assert.deepEqual(aggregate(rows, TODAY, groupBy).groups.map(groupKey), keys);
    });
  }

  it("names a counterparty after its most recent known name", () => {
    const rows = [
      derived({ id: "z", document: "12345678000190", localDate: "2026-01-01", counterpartyName: "OLD NAME, HIGHER ID" }),
      derived({ id: "b", document: "12345678000190", localDate: "2026-05-01", counterpartyName: "SAME DAY, LOWER ID" }),
      derived({ id: "c", document: "12345678000190", localDate: "2026-05-01", counterpartyName: "NEW NAME" }),
      derived({ id: "d", document: "12345678000190", localDate: "2026-06-01", counterpartyName: null }),
      derived({ id: "y", document: "22222222000122", localDate: "2026-05-01", counterpartyName: "SECOND, HIGHER ID", amountCents: -500 }),
      derived({ id: "x", document: "22222222000122", localDate: "2026-05-01", counterpartyName: "SECOND, LOWER ID", amountCents: -500 }),
      derived({ id: "e", document: "99999999000199", counterpartyName: null, amountCents: -1 }),
    ];
    const names = aggregate(rows, TODAY, GROUP_BY.counterparty).groups.map((group) => group.kind === "keyed" && group.name);

    assert.deepEqual(names, ["NEW NAME", "SECOND, HIGHER ID", null]);
  });

  it("leaves the no-counterparty group unnamed even when a row without a document carries a payee name", () => {
    const rows = [derived({ id: "a", document: null, counterpartyName: "JOAO DA SILVA" }), derived({ id: "b", document: null, counterpartyName: null })];
    const [group] = aggregate(rows, TODAY, GROUP_BY.counterparty).groups;

    assert.deepEqual(group?.kind === "keyed" && [group.key, group.name, group.count], [null, null, 2]);
  });

  it("leaves other axes unnamed", () => {
    const [group] = aggregate([derived({ counterpartyName: "SOMEONE" })], TODAY, GROUP_BY.merchant).groups;

    assert.equal(group?.kind === "keyed" && group.name, null);
  });

  const CAP_CASES: readonly { readonly merchants: number; readonly groups: number; readonly folded: number | undefined }[] = [
    { merchants: 20, groups: 20, folded: undefined },
    { merchants: 21, groups: 21, folded: 1 },
    { merchants: 30, groups: 21, folded: 10 },
  ];

  for (const { merchants, groups, folded } of CAP_CASES) {
    it(`caps ${merchants} merchants at twenty plus others`, () => {
      const rows = Array.from({ length: merchants }, (_, index) => derived({ id: `t-${index}`, descriptionNorm: `M${String(index).padStart(2, "0")}`, amountCents: -(index + 1) * 100 }));
      const result = aggregate(rows, TODAY, GROUP_BY.merchant).groups;
      const last = result.at(-1);

      assert.equal(result.length, groups);
      assert.equal(last?.kind === "others" && last.groupCount, folded ?? false);
    });
  }

  it("does not cap category or account", () => {
    const accounts = Array.from({ length: 25 }, (_, index) => derived({ id: `t-${index}`, accountId: `acc-${index}`, amountCents: -100 }));
    const categories = [...Object.values(CATEGORIES).map(({ id }, index) => derived({ id: `c-${index}`, categoryId: id, amountCents: -100 })), derived({ id: "none", categoryId: null })];

    assert.equal(aggregate(accounts, TODAY, GROUP_BY.account).groups.length, 25);
    assert.equal(aggregate(categories, TODAY).groups.length, categories.length);
    assert.ok(categories.length > 20);
  });

  it("does not cap subcategories, and keys rows without one on their group", () => {
    const leaves = TAXONOMY.filter((entry) => entry.parentId !== null).slice(0, 25);
    const rows = [
      ...leaves.map((entry, index) => derived({ id: `s-${index}`, categoryId: entry.id, amountCents: -100 })),
      derived({ id: "group-only", categoryId: "19000000", amountCents: -100 }),
      derived({ id: "uncategorized", categoryId: null, amountCents: -100 }),
    ];

    const keys = aggregate(rows, TODAY, GROUP_BY.subcategory).groups.map((group) => group.kind === "keyed" && group.key);

    assert.equal(keys.length, 27);
    assert.ok(keys.includes("19000000"));
    assert.ok(keys.includes(null));
  });

  it("breaks a category tie by key, uncategorized first", () => {
    const result = aggregate([
      derived({ id: "b", categoryId: "11000000", amountCents: -100 }),
      derived({ id: "a", categoryId: "09000000", amountCents: -100 }),
      derived({ id: "n", categoryId: null, amountCents: 100 }),
    ], TODAY);

    assert.deepEqual(result.groups.map(groupKey), [null, "09000000", "11000000"]);
  });

  it("folds the smallest spenders into others with summed money and the overall top ten sample", () => {
    const leaders = Array.from({ length: 20 }, (_, index) => derived({ id: `lead-${index}`, descriptionNorm: `LEADER ${String(index).padStart(2, "0")}`, amountCents: -100_000 }));
    const small = Array.from({ length: 3 }, (_, index) => Array.from({ length: 4 }, (__, row) => derived({
      id: `g${index}-r${row}`, descriptionNorm: `SMALL ${index}`, amountCents: -(index * 10 + row + 1),
    }))).flat();
    const others = aggregate([...leaders, ...small, derived({ id: "g0-refund", descriptionNorm: "SMALL 0", amountCents: 5 })], TODAY, GROUP_BY.merchant).groups.at(-1);

    assert.ok(others?.kind === "others");
    assert.equal(others.groupCount, 3);
    assert.equal(others.count, 13);
    assert.equal(others.spentCents, 1 + 2 + 3 + 4 + 11 + 12 + 13 + 14 + 21 + 22 + 23 + 24);
    assert.equal(others.receivedCents, 5);
    assert.equal(others.totalCents, 5 - others.spentCents);
    assert.deepEqual(others.sampleIds, ["g2-r3", "g2-r2", "g2-r1", "g2-r0", "g1-r3", "g1-r2", "g1-r1", "g1-r0", "g0-refund", "g0-r3"]);
  });
});

describe("groupRows", () => {
  const merchants = Array.from({ length: 25 }, (_, index) => derived({ id: `t-${index}`, descriptionNorm: `M${String(index).padStart(2, "0")}`, amountCents: -(index + 1) * 100 }));

  it("keeps every merchant, past the cap aggregate folds at", () => {
    const grouped = groupRows(merchants, TODAY, GROUP_BY.merchant);

    assert.equal(grouped.states.length, 25);
    assert.equal(grouped.states[0]?.key, "M24");
  });

  it("reports the same period totals as aggregate", () => {
    const rows = [...merchants, derived({ id: "in", amountCents: 900 }), derived({ id: "later", localDate: "2026-07-05", amountCents: -300 })];
    const grouped = groupRows(rows, TODAY, GROUP_BY.merchant);
    const summary = aggregate(rows, TODAY, GROUP_BY.merchant);

    assert.equal(grouped.spentCents, summary.spentCents);
    assert.equal(grouped.receivedCents, summary.receivedCents);
    assert.deepEqual(grouped.upcoming, summary.upcoming);
  });

  it("groups by category when no axis is given", () => {
    assert.deepEqual(groupRows([derived({ categoryId: "200100000" })], TODAY).states.map((state) => state.key), ["20000000"]);
  });
});

describe("groupRows by card", () => {
  const ANA = { id: "card_aaaaaaaaaaaa", name: "Cartão da Ana", type: "adicional" } as const;
  const rows: readonly CountedTransaction[] = [
    derived({ id: "h", accountId: "card-a", cardLastFour: "1111", amountCents: -10_000 }),
    derived({ id: "a1", accountId: "card-a", cardLastFour: "2222", amountCents: -4_000 }),
    { ...derived({ id: "a2", accountId: "card-a", cardLastFour: "2222", amountCents: -3_000 }), namedCard: ANA },
    { ...derived({ id: "a3", accountId: "card-a", cardLastFour: "3333", amountCents: -9_500 }), namedCard: ANA },
    derived({ id: "pay", accountId: "card-a", cardLastFour: null, amountCents: 20_000 }),
    derived({ id: "chk", accountId: "chk", cardLastFour: null, amountCents: -500 }),
  ];
  const grouped = groupRows(rows, TODAY, GROUP_BY.card);

  it("puts every row in exactly one bucket, so the buckets add up to the totals", () => {
    assert.equal(grouped.states.reduce((sum, state) => sum + state.rows.length, 0), rows.length);
    assert.equal(grouped.states.reduce((sum, state) => sum + state.spentCents, 0), grouped.spentCents);
    assert.equal(grouped.states.reduce((sum, state) => sum + state.receivedCents, 0), grouped.receivedCents);
  });

  it("keys a named row on its card, never on its number, and orders the buckets by spending", () => {
    assert.deepEqual(grouped.states.map((state) => [state.key, state.rows.map((row) => row.id)]), [
      [JSON.stringify(["named", ANA.id]), ["a2", "a3"]],
      [JSON.stringify(["card", "card-a", "1111"]), ["h"]],
      [JSON.stringify(["card", "card-a", "2222"]), ["a1"]],
      [JSON.stringify(["card", "chk", null]), ["chk"]],
      [JSON.stringify(["card", "card-a", null]), ["pay"]],
    ]);
  });

  it("caps the axis at 20 like merchants", () => {
    assert.equal(groupLimit(GROUP_BY.card), 20);
  });
});

describe("groupLimit", () => {
  const LIMITS: readonly { readonly groupBy: (typeof GROUP_BY)[keyof typeof GROUP_BY]; readonly limit: number }[] = [
    { groupBy: GROUP_BY.merchant, limit: 20 },
    { groupBy: GROUP_BY.counterparty, limit: 20 },
    { groupBy: GROUP_BY.category, limit: Number.POSITIVE_INFINITY },
    { groupBy: GROUP_BY.month, limit: Number.POSITIVE_INFINITY },
    { groupBy: GROUP_BY.account, limit: Number.POSITIVE_INFINITY },
  ];

  for (const { groupBy, limit } of LIMITS) {
    it(`lists ${String(limit)} ${groupBy} groups before folding`, () => {
      assert.equal(groupLimit(groupBy), limit);
    });
  }
});

describe("groupName", () => {
  it("names a counterparty after the most recent name across the rows given", () => {
    const rows = [
      derived({ id: "a", document: "12345678000190", localDate: "2026-01-01", counterpartyName: "OLD" }),
      derived({ id: "b", document: "12345678000190", localDate: "2026-03-01", counterpartyName: "NEW" }),
    ];

    assert.equal(groupName(GROUP_BY.counterparty, rows), "NEW");
  });

  it("leaves the other axes unnamed", () => {
    assert.equal(groupName(GROUP_BY.merchant, [derived({ counterpartyName: "SOMEONE" })]), null);
  });
});

describe("money set aside: a period without any", () => {
  const ROWS = [
    derived({ id: "groceries", categoryId: "11000000", amountCents: -20_000 }),
    derived({ id: "pix-friend", categoryId: "05060000", amountCents: -2_500, operationType: "PIX" }),
    derived({ id: "dividends", categoryId: "03060000", amountCents: 1_234 }),
    derived({ id: "salary", categoryId: "01000000", amountCents: 500_000 }),
    derived({ id: "own", categoryId: "04000000", amountCents: -7_000 }),
  ];

  it("keeps spent, received, group totals and group order as they were", () => {
    const result = aggregate(ROWS, TODAY);

    assert.equal(result.spentCents, 22_500);
    assert.equal(result.receivedCents, 501_234);
    assert.deepEqual(result.groups.map((group) => [groupKey(group), group.totalCents]), [
      ["01000000", 500_000],
      ["11000000", -20_000],
      ["04000000", -7_000],
      ["05000000", -2_500],
      ["03000000", 1_234],
    ]);
  });

  it("counts interest and dividends as income, and a fee filed there as spending", () => {
    const result = aggregate([
      derived({ id: "dividends", categoryId: "03060000", amountCents: 1_234 }),
      derived({ id: "fee", categoryId: "03060000", amountCents: -99 }),
    ], TODAY);

    assert.equal(result.receivedCents, 1_234);
    assert.equal(result.spentCents, 99);
  });
});

const POT = "TRANSFERENCIA_SALDO_RESERVADO";

function savedOf(rows: readonly CountedTransaction[], groupBy: (typeof GROUP_BY)[keyof typeof GROUP_BY] = GROUP_BY.category) {
  const result = aggregate(rows, TODAY, groupBy);
  return { spent: result.spentCents, received: result.receivedCents, deposited: result.saved.depositedCents, withdrawn: result.saved.withdrawnCents, result };
}

describe("money set aside counts as saved", () => {
  const LEAVES = ["03000000", "03010000", "03020000", "03030000", "03040000", "03050000", "03070000"];
  for (const id of LEAVES) {
    it(`saves money put into or taken out of ${id}, by sign`, () => {
      const { spent, received, deposited, withdrawn } = savedOf([
        derived({ id: "in", categoryId: id, amountCents: -10_000 }),
        derived({ id: "out", categoryId: id, amountCents: 4_000 }),
      ]);

      assert.deepEqual({ spent, received, deposited, withdrawn }, { spent: 0, received: 0, deposited: 10_000, withdrawn: 4_000 });
    });
  }

  it("saves a card row filed under Investimentos in both card modes", () => {
    const rows: readonly CountedTransaction[] = [
      { ...derived({ id: "card", accountType: "CREDIT", categoryId: "03020000", amountCents: -7_000 }), billMonth: "2026-06" },
    ];
    for (const groupBy of [GROUP_BY.category, GROUP_BY.month]) {
      const { spent, deposited } = savedOf(rows, groupBy);
      assert.deepEqual({ spent, deposited }, { spent: 0, deposited: 7_000 });
    }
    const { spent, deposited } = savedOf([derived({ id: "card", accountType: "CREDIT", categoryId: "03020000", amountCents: -7_000 })], GROUP_BY.month);
    assert.deepEqual({ spent, deposited }, { spent: 0, deposited: 7_000 });
  });

  const DERIVED_SOURCES: readonly (CategorySource | null)[] = ["pluggy", "identity", "learned", "mcc", null];
  for (const source of DERIVED_SOURCES) {
    it(`saves a pot row whose category came from ${String(source)}, even an own transfer`, () => {
      const { deposited, withdrawn, spent, received } = savedOf([
        derived({ id: "pot-in", categoryId: "05060000", category: "05000000", categorySrc: source, subcategory: "05060000", operationType: POT, amountCents: -3_000 }),
        derived({ id: "pot-out", categoryId: "04000000", category: "04000000", categorySrc: source, subcategory: null, operationType: POT, amountCents: 1_000 }),
      ]);

      assert.deepEqual({ spent, received, deposited, withdrawn }, { spent: 0, received: 0, deposited: 3_000, withdrawn: 1_000 });
    });
  }

  const MANUAL: readonly CategorySource[] = ["override", "counterparty"];
  for (const source of MANUAL) {
    it(`lets a ${source} correction decide a pot row through the normal rules`, () => {
      const pot = { operationType: POT, categoryId: "05060000", categorySrc: source, subcategory: null } as const;
      const spentRow = savedOf([derived({ ...pot, id: "a", category: "11000000", amountCents: -3_000 })]);
      const ownRow = savedOf([derived({ ...pot, id: "b", category: "04000000", amountCents: -3_000 })]);
      const investedRow = savedOf([derived({ ...pot, id: "c", category: "03000000", amountCents: -3_000 })]);

      assert.deepEqual([spentRow.spent, spentRow.deposited], [3_000, 0]);
      assert.deepEqual([ownRow.spent, ownRow.received, ownRow.deposited, ownRow.withdrawn], [0, 0, 0, 0]);
      assert.deepEqual([investedRow.spent, investedRow.deposited], [0, 3_000]);
    });
  }

  it("adds nothing for a zero-amount pot row", () => {
    const { result } = savedOf([derived({ categoryId: "05060000", operationType: POT, amountCents: 0 })]);

    assert.deepEqual(result.saved, { depositedCents: 0, withdrawnCents: 0 });
    assert.equal(result.groups[0]?.count, 1);
  });

  it("does not take a code that only looks like the pot's for one", () => {
    for (const operationType of ["transferencia_saldo_reservado", `${POT} `]) {
      assert.equal(savedOf([derived({ categoryId: "05060000", operationType, amountCents: -3_000 })]).spent, 3_000);
    }
  });

  it("keeps a future pot or investment row in upcoming, not in saved", () => {
    const { result } = savedOf([
      derived({ id: "pot", localDate: "2026-07-02", categoryId: "05060000", operationType: POT, amountCents: -3_000 }),
      derived({ id: "cdb", localDate: "2026-07-03", categoryId: "03000000", amountCents: -5_000 }),
    ]);

    assert.deepEqual(result.saved, { depositedCents: 0, withdrawnCents: 0 });
    assert.deepEqual(result.upcoming, { totalCents: -8_000, count: 2 });
  });

  it("carries saved in each group, and the groups add up to the totals", () => {
    const { result } = savedOf([
      derived({ id: "cdb", categoryId: "03000000", amountCents: -50_000 }),
      derived({ id: "pot", categoryId: "05060000", operationType: POT, amountCents: 2_000 }),
      derived({ id: "food", categoryId: "11000000", amountCents: -1_000 }),
    ]);
    const byKey = new Map(result.groups.map((group) => [groupKey(group), group]));

    assert.deepEqual([byKey.get("03000000")?.savedDepositedCents, byKey.get("03000000")?.savedWithdrawnCents], [50_000, 0]);
    assert.deepEqual([byKey.get("05000000")?.savedDepositedCents, byKey.get("05000000")?.savedWithdrawnCents], [0, 2_000]);
    assert.deepEqual([byKey.get("11000000")?.savedDepositedCents, byKey.get("11000000")?.spentCents], [0, 1_000]);
    assert.deepEqual(result.saved, { depositedCents: 50_000, withdrawnCents: 2_000 });
    assert.equal(byKey.get("03000000")?.totalCents, -50_000, "a group total stays the signed sum of its rows");
  });

  it("folds the saved money of capped merchants into Outros", () => {
    const leaders = Array.from({ length: 20 }, (_, index) => derived({ id: `lead-${index}`, descriptionNorm: `LEADER ${String(index).padStart(2, "0")}`, amountCents: -100_000 }));
    const savers = [
      derived({ id: "cdb", descriptionNorm: "APLICACAO CDB", categoryId: "03000000", amountCents: -700 }),
      derived({ id: "pot", descriptionNorm: "DINHEIRO RETIRADO", categoryId: "05060000", operationType: POT, amountCents: 300 }),
    ];
    const result = aggregate([...leaders, ...savers], TODAY, GROUP_BY.merchant);
    const others = result.groups.at(-1);

    assert.ok(others?.kind === "others");
    assert.deepEqual([others.savedDepositedCents, others.savedWithdrawnCents], [700, 300]);
    assert.deepEqual(result.saved, { depositedCents: 700, withdrawnCents: 300 });
  });

  it("reports the same saved totals from groupRows as from aggregate", () => {
    const rows = [derived({ id: "cdb", categoryId: "03000000", amountCents: -5_000 }), derived({ id: "out", categoryId: "03000000", amountCents: 1_000 })];

    assert.deepEqual(groupRows(rows, TODAY).saved, aggregate(rows, TODAY).saved);
  });

  it("keeps a saved row out of the subcategory gaps' spending", () => {
    assert.deepEqual(subcategoryGaps([derived({ id: "cdb", categoryId: "03000000", amountCents: -5_000 })], TODAY), [
      { category: "03000000", count: 1, spentCents: 0 },
    ]);
  });
});

describe("a bill payment stamped by the read (ADR-0018)", () => {
  const stamped = (overrides: Parameters<typeof derived>[0]): CountedTransaction => ({ ...derived(overrides), billPayment: true });

  it("leaves both sides out of spent and received, and keeps them in their groups' total and count", () => {
    const result = aggregate([
      stamped({ id: "debit", accountType: "BANK", categoryId: "05000000", amountCents: -30_000 }),
      stamped({ id: "credit", accountType: "CREDIT", categoryId: "05060000", amountCents: 30_000 }),
      derived({ id: "food", categoryId: "11000000", amountCents: -1_000 }),
    ], TODAY);
    const transfers = result.groups.find((group) => groupKey(group) === "05000000");

    assert.equal(result.spentCents, 1_000);
    assert.equal(result.receivedCents, 0);
    assert.deepEqual([transfers?.spentCents, transfers?.receivedCents, transfers?.totalCents, transfers?.count], [0, 0, 0, 2]);
  });

  it("still counts a stamped savings pot as saved: the pot rule comes first", () => {
    const result = aggregate([stamped({ categoryId: "05060000", operationType: POT, amountCents: -5_000 })], TODAY);

    assert.deepEqual(result.saved, { depositedCents: 5_000, withdrawnCents: 0 });
  });

  it("leaves a stamped investment row out rather than counting it as saved", () => {
    const result = aggregate([stamped({ categoryId: "03000000", amountCents: -5_000 })], TODAY);

    assert.deepEqual([result.spentCents, result.saved.depositedCents], [0, 0]);
  });

  it("follows the sign for a stamped row the user corrected", () => {
    const result = aggregate([stamped({ categoryId: "05000000", category: "11000000", categorySrc: "override", subcategory: null, amountCents: -5_000 })], TODAY);

    assert.equal(result.spentCents, 5_000);
  });

  it("counts an unstamped checking debit only Pluggy called a card bill payment", () => {
    assert.equal(aggregate([derived({ accountType: "BANK", categoryId: "05100000", amountCents: -5_000 })], TODAY).spentCents, 5_000);
  });
});
