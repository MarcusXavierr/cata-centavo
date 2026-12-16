import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { attributeToBills, spentMonthOfBill, spentMonthOfClosing, type CardCycles, type CardWindow } from "../../src/core/bill-attribution.ts";
import type { DerivedTransaction } from "../../src/core/transaction.ts";
import { bill } from "../fakes/bill-builder.ts";
import { derived } from "../fakes/transaction-builder.ts";

function card(overrides: Partial<CardCycles> = {}): CardCycles {
  return { accountId: "card-1", bills: [], storedClosingDay: null, balanceDueDate: null, ...overrides };
}

function cardRow(id: string, localDate: string, billId: string | null): DerivedTransaction {
  return derived({ id, accountId: "card-1", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", localDate, billId });
}

function month(value: string): { readonly startDate: string; readonly endDate: string } {
  const [year, monthNumber] = value.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year ?? 0, monthNumber ?? 0, 0)).getUTCDate();
  return { startDate: `${value}-01`, endDate: `${value}-${String(lastDay)}` };
}

function window(overrides: Partial<CardWindow> = {}): CardWindow {
  return { accountId: "card-1", from: null, to: null, partial: false, closesOn: null, ...overrides };
}

const OCT_BILL = bill({ id: "oct", closingDate: "2026-11-08", dueDate: "2026-11-15" });
const NOV_BILL = bill({ id: "nov", closingDate: "2026-12-08", dueDate: "2026-12-15" });

describe("spentMonthOfClosing names a bill by the month most of its cycle falls in", () => {
  const CASES: readonly { readonly closingDate: string; readonly expected: string }[] = [
    { closingDate: "2026-12-08", expected: "2026-11" },
    { closingDate: "2026-11-15", expected: "2026-10" },
    { closingDate: "2026-11-16", expected: "2026-11" },
    { closingDate: "2026-11-25", expected: "2026-11" },
    { closingDate: "2026-02-28", expected: "2026-02" },
    { closingDate: "2026-01-31", expected: "2026-01" },
    { closingDate: "2027-01-08", expected: "2026-12" },
  ];

  for (const { closingDate, expected } of CASES) {
    it(`a bill closing on ${closingDate} is ${expected}'s`, () => {
      assert.equal(spentMonthOfClosing(closingDate), expected);
    });
  }
});

describe("spentMonthOfBill", () => {
  it("reads the closing date when the bill has one", () => {
    assert.equal(spentMonthOfBill(NOV_BILL), "2026-11");
  });

  it("prefers the closing date to the due date when the two name different months", () => {
    assert.equal(spentMonthOfBill(bill({ closingDate: "2026-12-20", dueDate: "2026-12-28" })), "2026-12");
  });

  it("takes the month before the due month when the bill has no closing date", () => {
    assert.equal(spentMonthOfBill(bill({ closingDate: null, dueDate: "2027-01-05" })), "2026-12");
  });
});

describe("attributeToBills names the open bill from what the card publishes, else from what is stored", () => {
  const CASES: readonly {
    readonly name: string;
    readonly card: CardCycles;
    readonly today: string;
    readonly spentMonth: string;
    readonly closesOn: string | null;
  }[] = [
    {
      name: "an open bill names itself",
      card: card({ bills: [NOV_BILL, bill({ id: "dec", closingDate: "2027-01-08", dueDate: "2027-01-15" })] }),
      today: "2026-12-20",
      spentMonth: "2026-12",
      closesOn: "2027-01-08",
    },
    {
      name: "an open bill without a closing date is the month before its due month",
      card: card({ bills: [bill({ id: "dec", closingDate: null, dueDate: "2027-01-15" })] }),
      today: "2026-12-20",
      spentMonth: "2026-12",
      closesOn: null,
    },
    {
      name: "after a closed bill the next one closes on the same day a month later",
      card: card({ bills: [OCT_BILL, NOV_BILL] }),
      today: "2026-12-20",
      spentMonth: "2026-12",
      closesOn: "2027-01-08",
    },
    {
      name: "a closing day past the end of the next month is clamped to it",
      card: card({ bills: [bill({ closingDate: "2026-01-31", dueDate: "2026-02-07" })] }),
      today: "2026-02-10",
      spentMonth: "2026-02",
      closesOn: "2026-02-28",
    },
    {
      name: "after a closed bill without a closing date the open one is its due month's",
      card: card({ bills: [bill({ closingDate: null, dueDate: "2026-12-15" })] }),
      today: "2026-12-20",
      spentMonth: "2026-12",
      closesOn: null,
    },
    {
      name: "a stored closing day still ahead closes this month",
      card: card({ storedClosingDay: 25 }),
      today: "2026-12-20",
      spentMonth: "2026-12",
      closesOn: "2026-12-25",
    },
    {
      name: "a stored closing day reached today closes next month",
      card: card({ storedClosingDay: 25 }),
      today: "2026-12-25",
      spentMonth: "2027-01",
      closesOn: "2027-01-25",
    },
    {
      name: "the balance due date alone names its own month",
      card: card({ balanceDueDate: "2026-12-15" }),
      today: "2026-12-20",
      spentMonth: "2026-12",
      closesOn: null,
    },
  ];

  for (const { name, card: cycles, today, spentMonth, closesOn } of CASES) {
    it(name, () => {
      const rows = [cardRow("open", today, null)];

      const inside = attributeToBills({ rows, cards: [cycles], ...month(spentMonth), today });
      const before = attributeToBills({ rows, cards: [cycles], ...month(`${String(Number(spentMonth.slice(0, 4)) - 1)}${spentMonth.slice(4)}`), today });

      assert.deepEqual(inside.rows.map(({ id }) => id), ["open"]);
      assert.equal(inside.cards[0]?.partial, true);
      assert.equal(inside.cards[0]?.closesOn, closesOn);
      assert.deepEqual(before.rows, []);
      assert.deepEqual(before.cards, []);
    });
  }

  it("with no closing information at all, a row counts in its own month and the window is unknown", () => {
    const result = attributeToBills({ rows: [cardRow("lost", "2026-12-20", null)], cards: [card()], ...month("2026-12"), today: "2026-12-20" });

    assert.deepEqual(result.rows.map(({ id }) => id), ["lost"]);
    assert.deepEqual(result.cards, [window()]);
  });
});

describe("attributeToBills places a row on a bill getBills no longer returns by the card's closing day", () => {
  const CASES: readonly { readonly name: string; readonly card: CardCycles; readonly localDate: string; readonly expected: string }[] = [
    { name: "a day before the closing day closes this month", card: card({ bills: [NOV_BILL] }), localDate: "2026-08-07", expected: "2026-07" },
    { name: "the closing day itself closes next month", card: card({ bills: [NOV_BILL] }), localDate: "2026-08-08", expected: "2026-08" },
    { name: "the newest closing day wins over a stored one", card: card({ bills: [NOV_BILL], storedClosingDay: 25 }), localDate: "2026-08-05", expected: "2026-07" },
    { name: "a stored day stands in when no bill has a closing date", card: card({ storedClosingDay: 25 }), localDate: "2026-08-26", expected: "2026-09" },
    { name: "with nothing to go on the row keeps its own month", card: card({ balanceDueDate: "2027-01-15" }), localDate: "2026-08-20", expected: "2026-08" },
    {
      name: "the closing day comes from the newest bill that has one",
      card: card({ bills: [NOV_BILL, bill({ id: "open", closingDate: null, dueDate: "2027-01-15" })] }),
      localDate: "2026-08-05",
      expected: "2026-07",
    },
  ];

  for (const { name, card: cycles, localDate, expected } of CASES) {
    it(name, () => {
      const result = attributeToBills({ rows: [cardRow("old", localDate, "gone")], cards: [cycles], ...month(expected), today: "2026-12-20" });

      assert.deepEqual(result.rows.map(({ id }) => id), ["old"]);
    });
  }
});

describe("attributeToBills", () => {
  const cards = [card({ bills: [OCT_BILL, NOV_BILL] })];
  const rows = [
    cardRow("nov-20", "2026-11-20", "nov"),
    cardRow("dec-03", "2026-12-03", "nov"),
    cardRow("nov-05", "2026-11-05", "oct"),
    cardRow("future", "2027-01-10", null),
    derived({ id: "pix", accountId: "acc-1", localDate: "2026-12-03" }),
  ];

  it("trusts a row's own bill over the closing day, even on the closing day itself", () => {
    const result = attributeToBills({ rows: [cardRow("on-closing", "2026-12-08", "nov")], cards, ...month("2026-11"), today: "2026-12-20" });

    assert.deepEqual(result.rows.map(({ id }) => id), ["on-closing"]);
  });

  it("counts a row with no bill yet in the open bill, whatever its date", () => {
    const row = cardRow("unbilled", "2026-11-20", null);

    assert.deepEqual(attributeToBills({ rows: [row], cards, ...month("2026-12"), today: "2026-12-20" }).rows, [{ ...row, billMonth: "2026-12" }]);
    assert.deepEqual(attributeToBills({ rows: [row], cards, ...month("2026-11"), today: "2026-12-20" }).rows, []);
  });

  it("lists a card whose open bill falls in the range even before any row arrived", () => {
    const result = attributeToBills({ rows: [], cards, ...month("2026-12"), today: "2026-12-20" });

    assert.deepEqual(result.cards, [window({ from: "2026-12-09", to: "2027-01-08", partial: true, closesOn: "2027-01-08" })]);
  });

  it("takes a window edge from the published closing date when it drifted from the closing day", () => {
    const drifted = card({ bills: [bill({ id: "oct", closingDate: "2026-11-10", dueDate: "2026-11-17" }), NOV_BILL] });

    const result = attributeToBills({ rows: [cardRow("nov-20", "2026-11-20", "nov")], cards: [drifted], ...month("2026-11"), today: "2026-12-20" });

    assert.deepEqual(result.cards, [window({ from: "2026-11-11", to: "2026-12-08" })]);
  });

  it("ends the window on the latest closing date when drift names two bills after one month, in either order", () => {
    const early = bill({ id: "nov-early", closingDate: "2026-11-20", dueDate: "2026-11-27" });
    const late = bill({ id: "nov-late", closingDate: "2026-12-09", dueDate: "2026-12-16" });
    const december = bill({ id: "dec", closingDate: "2027-01-07", dueDate: "2027-01-14" });

    for (const bills of [[early, late, december], [late, early, december]]) {
      const result = attributeToBills({ rows: [cardRow("early", "2026-11-10", "nov-early")], cards: [card({ bills })], ...month("2026-11"), today: "2027-01-20" });

      assert.equal(result.cards[0]?.to, "2026-12-09");
    }
  });

  it("places a closing day of 15 in the month after the bill's", () => {
    const stored = card({ storedClosingDay: 15 });

    const result = attributeToBills({ rows: [cardRow("old", "2026-11-20", "old")], cards: [stored], ...month("2026-11"), today: "2026-12-20" });

    assert.deepEqual(result.cards, [window({ from: "2026-11-16", to: "2026-12-15" })]);
  });

  it("counts a row by the bill it landed on, tags it with the bill's month, and lets other accounts through untouched", () => {
    const result = attributeToBills({ rows, cards, ...month("2026-11"), today: "2026-12-20" });

    assert.deepEqual(result.rows.map(({ id, billMonth }) => [id, billMonth]), [["nov-20", "2026-11"], ["dec-03", "2026-11"], ["pix", undefined]]);
    assert.deepEqual(result.cards, [window({ from: "2026-11-09", to: "2026-12-08" })]);
  });

  it("keeps a future row only in the range its date falls in, both ends included", () => {
    const future = [cardRow("dec-25", "2026-12-25", null), cardRow("jan-01", "2027-01-01", null), cardRow("jan-31", "2027-01-31", null), cardRow("feb-01", "2027-02-01", null)];

    const december = attributeToBills({ rows: future, cards, ...month("2026-12"), today: "2026-12-20" });
    const january = attributeToBills({ rows: future, cards, ...month("2027-01"), today: "2026-12-20" });

    assert.deepEqual(december.rows.map(({ id }) => id), ["dec-25"]);
    assert.deepEqual(january.rows.map(({ id, billMonth }) => [id, billMonth]), [["jan-01", undefined], ["jan-31", undefined]]);
    assert.deepEqual(january.cards, [window()]);
  });

  it("spans every attributed bill and marks the open one partial", () => {
    const result = attributeToBills({ rows, cards, startDate: "2026-10-01", endDate: "2026-12-31", today: "2026-12-20" });

    assert.deepEqual(result.cards, [window({ from: "2026-10-09", to: "2027-01-08", partial: true, closesOn: "2027-01-08" })]);
  });

  it("synthesizes a window edge from the closing day when no bill gives it", () => {
    const late = card({ accountId: "card-2", bills: [bill({ id: "late", closingDate: "2026-11-25", dueDate: "2026-12-02" })] });
    const row = derived({ id: "late-row", accountId: "card-2", accountType: "CREDIT", localDate: "2026-10-26", billId: "late" });

    const result = attributeToBills({ rows: [row], cards: [late], ...month("2026-11"), today: "2026-12-20" });

    assert.deepEqual(result.cards, [window({ accountId: "card-2", from: "2026-10-26", to: "2026-11-25" })]);
  });

  it("lists cards in accountId order", () => {
    const second = card({ accountId: "card-0", bills: [NOV_BILL] });
    const row = derived({ id: "zero", accountId: "card-0", accountType: "CREDIT", localDate: "2026-11-20", billId: "nov" });

    const result = attributeToBills({ rows: [...rows, row], cards: [...cards, second], ...month("2026-11"), today: "2026-12-20" });

    assert.deepEqual(result.cards.map(({ accountId }) => accountId), ["card-0", "card-1"]);
  });
});
