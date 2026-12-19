import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { TransactionFilter } from "../../src/core/contracts.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { conditionLayout, evaluateFlags, normalizeMatch, type RawTransactionMatch } from "../../src/core/transaction-match.ts";
import { openDatabase } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createNamedCardStore } from "../../src/storage/named-cards.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { tx } from "../fakes/transaction-builder.ts";

/**
 * Bank rows carry a document and a payment method and never an MCC; card rows
 * carry an MCC and never the other two. That split is the real data's, and it
 * is what makes a naive `NOT (…)` drop rows.
 */
function bank(id: string, day: number, amountCents: number, fields: Partial<Transaction>): Transaction {
  const localDate = `2026-05-${String(day).padStart(2, "0")}`;
  return tx({ id, accountId: "acc-bank", localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, ...fields });
}

function card(id: string, day: number, amountCents: number, fields: Partial<Transaction>): Transaction {
  return bank(id, day, amountCents, { accountId: "acc-card", accountType: "CREDIT", accountSubtype: "CREDIT_CARD", ...fields });
}

const ROWS: readonly Transaction[] = [
  bank("b-branch1", 10, -2_000, { descriptionNorm: "PIX ENVIADO LOJA A", document: "12345678000190", paymentMethod: "PIX", categoryId: "05000000" }),
  bank("b-branch2", 11, -3_000, { descriptionNorm: "TED ENVIADA LOJA B", document: "12345678000271", paymentMethod: "TED", categoryId: "05000000" }),
  bank("b-other", 12, -5_000, { descriptionNorm: "PIX ENVIADO OUTRA", document: "12345679000100", paymentMethod: "PIX", categoryId: "05000000" }),
  bank("b-cpf", 13, -1_500, { descriptionNorm: "PIX ENVIADO PESSOA", document: "12345678901", paymentMethod: "PIX", categoryId: "05000000" }),
  bank("b-ifood-pix", 14, -6_000, { descriptionNorm: "PIX ENVIADO IFOOD", document: "55555555000155", paymentMethod: "PIX", categoryId: "05000000" }),
  bank("b-acai", 15, -1_200, { descriptionNorm: "ACAI DO ZE", paymentMethod: "BOLETO", categoryId: "11010000" }),
  bank("b-uncat", 16, -1_000, { descriptionNorm: "SEM CATEGORIA", categoryId: null }),
  bank("b-uber", 17, -2_500, { descriptionNorm: "UBER *TRIP", categoryId: "19010000" }),
  bank("b-late", 30, -900, { descriptionNorm: "PADARIA", paymentMethod: "PIX", categoryId: "11000000" }),
  card("c-ifood", 20, -4_500, { descriptionNorm: "IFOOD *RESTAURANTE X", mcc: "5812", categoryId: "11020000", cardLastFour: "1111" }),
  card("c-vet", 21, -7_000, { descriptionNorm: "PETSHOP", mcc: "742", categoryId: "99999999", cardLastFour: "2222" }),
  card("c-99pop", 22, -1_800, { descriptionNorm: "99 POP CORRIDA", mcc: "4121", categoryId: "19010000", cardLastFour: "1111" }),
  card("c-mercado", 23, -8_000, { descriptionNorm: "IFOOD MERCADO", mcc: "5411", categoryId: "11010000" }),
];

const WIDE: TransactionFilter = { accountIds: ["acc-bank", "acc-card"], from: "2026-01-01", to: "2026-12-31" };

function storeWithRows() {
  const db = openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
  const store = createTransactionStore(db, fakeLogger());
  store.replaceAccount("acc-bank", "conn-1", ROWS.filter((row) => row.accountId === "acc-bank"), null);
  store.replaceAccount("acc-card", "conn-1", ROWS.filter((row) => row.accountId === "acc-card"), null);
  return { db, store };
}

/** The match as the tool boundary hands it to storage: normalized. */
function matching(raw: RawTransactionMatch, filter: Partial<TransactionFilter> = {}): TransactionFilter {
  return { ...WIDE, ...filter, match: normalizeMatch(raw) };
}

function sortedIds(rows: readonly { readonly id: string }[]): readonly string[] {
  return rows.map((row) => row.id).sort();
}

describe("match: each condition kind selects the rows it names", () => {
  const { store } = storeWithRows();
  const CASES: readonly { readonly name: string; readonly match: RawTransactionMatch; readonly expected: readonly string[] }[] = [
    { name: "cnpjRoot matches every branch of one company, and neither a neighbour nor a CPF with the same digits", match: { any: [{ cnpjRoot: "12.345.678" }] }, expected: ["b-branch1", "b-branch2"] },
    { name: "document matches one CNPJ exactly", match: { any: [{ document: "12.345.678/0001-90" }] }, expected: ["b-branch1"] },
    { name: "document matches a CPF", match: { any: [{ document: "123.456.789-01" }] }, expected: ["b-cpf"] },
    { name: "text matches the normalized description without accents", match: { any: [{ text: "Açaí" }] }, expected: ["b-acai"] },
    { name: "regex reads the normalized description, ignoring case", match: { any: [{ regex: "^uber|99 ?pop" }] }, expected: ["b-uber", "c-99pop"] },
    { name: "regex ignores accents in the pattern", match: { any: [{ regex: "açaí" }] }, expected: ["b-acai"] },
    { name: "mcc with a leading zero matches the stored code", match: { any: [{ mcc: "0742" }] }, expected: ["c-vet"] },
    { name: "mcc as stored", match: { any: [{ mcc: "742" }] }, expected: ["c-vet"] },
    { name: "paymentMethod in any case", match: { any: [{ paymentMethod: "pix" }] }, expected: ["b-branch1", "b-cpf", "b-ifood-pix", "b-late", "b-other"] },
    { name: "accountType", match: { any: [{ accountType: "CREDIT" }] }, expected: ["c-99pop", "c-ifood", "c-mercado", "c-vet"] },
    { name: "accountId", match: { any: [{ accountId: "acc-card" }] }, expected: ["c-99pop", "c-ifood", "c-mercado", "c-vet"] },
    { name: "amount bounds, both inclusive", match: { any: [{ amount: { minAmountCents: -5_000, maxAmountCents: -1_000 } }] }, expected: ["b-acai", "b-branch1", "b-branch2", "b-cpf", "b-other", "b-uber", "b-uncat", "c-99pop", "c-ifood"] },
    { name: "a lower amount bound alone", match: { any: [{ amount: { minAmountCents: -1_200 } }] }, expected: ["b-acai", "b-late", "b-uncat"] },
    { name: "an upper amount bound alone", match: { any: [{ amount: { maxAmountCents: -7_000 } }] }, expected: ["c-mercado", "c-vet"] },
    { name: "a category group matches its subcategories", match: { any: [{ category: "11000000" }] }, expected: ["b-acai", "b-late", "c-ifood", "c-mercado"] },
    { name: "a subcategory matches only itself", match: { any: [{ category: "11020000" }] }, expected: ["c-ifood"] },
    { name: "none matches what nothing categorized", match: { any: [{ category: "none" }] }, expected: ["b-uncat"] },
    { name: "the conditions of one rule are ANDed", match: { any: [{ regex: "ifood", paymentMethod: "PIX" }] }, expected: ["b-ifood-pix"] },
    { name: "the rules are ORed", match: { any: [{ mcc: "742" }, { text: "uber" }] }, expected: ["b-uber", "c-vet"] },
    { name: "an exclude removes what it catches", match: { any: [{ regex: "ifood" }], exclude: [{ text: "ifood mercado" }] }, expected: ["b-ifood-pix", "c-ifood"] },
    { name: "two excludes each remove their rows", match: { any: [{ accountType: "CREDIT" }], exclude: [{ mcc: "742" }, { mcc: "4121" }] }, expected: ["c-ifood", "c-mercado"] },
    { name: "an exclude rule removes only when all its conditions hold", match: { any: [{ regex: "ifood" }], exclude: [{ regex: "ifood", paymentMethod: "PIX" }] }, expected: ["c-ifood", "c-mercado"] },
    { name: "a rule that matches nothing", match: { any: [{ text: "nothing like this" }] }, expected: [] },
    { name: "cardLastFour matches every row of that card number", match: { any: [{ cardLastFour: "1111" }] }, expected: ["c-99pop", "c-ifood"] },
    { name: "cardLastFour reads a punctuated number as its digits", match: { any: [{ cardLastFour: "2-222" }] }, expected: ["c-vet"] },
    { name: "cardLastFour none matches only rows without a card number", match: { any: [{ accountId: "acc-card", cardLastFour: "none" }] }, expected: ["c-mercado"] },
    { name: "cardLastFour none also matches checking-account rows", match: { any: [{ cardLastFour: "none" }] }, expected: ["b-acai", "b-branch1", "b-branch2", "b-cpf", "b-ifood-pix", "b-late", "b-other", "b-uber", "b-uncat", "c-mercado"] },
  ];

  for (const { name, match, expected } of CASES) {
    it(name, () => {
      assert.deepEqual(sortedIds(store.query(matching(match))), expected);
    });
  }
});

describe("match: exclusions keep rows whose column is empty", () => {
  const { store } = storeWithRows();

  it("keeps the iFood card row, which has no payment method, when PIX is excluded", () => {
    const rows = store.query(matching({ any: [{ regex: "ifood" }], exclude: [{ paymentMethod: "PIX" }] }));
    assert.deepEqual(sortedIds(rows), ["c-ifood", "c-mercado"]);
  });

  it("keeps card rows, which have no document, when a CNPJ root is excluded", () => {
    const rows = store.query(matching({ any: [{ amount: { maxAmountCents: 0 } }], exclude: [{ cnpjRoot: "12345678" }] }));
    assert.deepEqual(sortedIds(rows), ["b-acai", "b-cpf", "b-ifood-pix", "b-late", "b-other", "b-uber", "b-uncat", "c-99pop", "c-ifood", "c-mercado", "c-vet"]);
  });

  it("keeps bank rows, which have no MCC, when an MCC is excluded", () => {
    const rows = store.query(matching({ any: [{ regex: "ifood" }], exclude: [{ mcc: "5411" }] }));
    assert.deepEqual(sortedIds(rows), ["b-ifood-pix", "c-ifood"]);
  });

  it("keeps rows with no document when a document is excluded", () => {
    const rows = store.query(matching({ any: [{ regex: "ifood" }], exclude: [{ document: "55555555000155" }] }));
    assert.deepEqual(sortedIds(rows), ["c-ifood", "c-mercado"]);
  });

  it("keeps bank rows, which have no card number, when a card's last four is excluded", () => {
    const rows = store.query(matching({ any: [{ regex: "ifood|uber" }], exclude: [{ cardLastFour: "1111" }] }));
    assert.deepEqual(sortedIds(rows), ["b-ifood-pix", "b-uber", "c-mercado"]);
  });

  it("keeps uncategorized rows when a category is excluded", () => {
    const rows = store.query(matching({ any: [{ accountId: "acc-bank" }], exclude: [{ category: "05000000" }] }));
    assert.deepEqual(sortedIds(rows), ["b-acai", "b-late", "b-uber", "b-uncat"]);
  });
});

describe("match: card and cardId resolve the named card when the query runs", () => {
  function withNamedCard() {
    const { db, store } = storeWithRows();
    const cards = createNamedCardStore(db);
    const saved = cards.insert({ name: "Cartão da Ana", nameKey: "cartao da ana", type: "adicional", members: [{ accountId: "acc-card", lastFour: "2222" }] });
    return { store, cards, saved };
  }

  it("catches exactly the rows of the card's numbers, whether named or by id", () => {
    const { store, saved } = withNamedCard();
    assert.deepEqual(sortedIds(store.query(matching({ any: [{ card: "Cartão da Ana" }] }))), ["c-vet"]);
    assert.deepEqual(sortedIds(store.query(matching({ any: [{ cardId: saved.id }] }))), ["c-vet"]);
  });

  it("picks up a number added to the card, with the same match", () => {
    const { store, cards, saved } = withNamedCard();
    const match = matching({ any: [{ card: "cartao da ana" }] });
    cards.update(saved.id, { name: "Cartão da Ana", nameKey: "cartao da ana", type: "adicional", members: [{ accountId: "acc-card", lastFour: "2222" }, { accountId: "acc-card", lastFour: "1111" }] });
    assert.deepEqual(sortedIds(store.query(match)), ["c-99pop", "c-ifood", "c-vet"]);
    assert.deepEqual(sortedIds(store.query(matching({ any: [{ cardId: saved.id }] }))), ["c-99pop", "c-ifood", "c-vet"]);
  });

  it("catches nothing for a name or an id no card has", () => {
    const { store } = withNamedCard();
    assert.deepEqual(sortedIds(store.query(matching({ any: [{ card: "bia" }] }))), []);
    assert.deepEqual(sortedIds(store.query(matching({ any: [{ cardId: "card_ffffffffffff" }] }))), []);
  });

  it("keeps rows with no card number when a named card is excluded", () => {
    const { store, saved } = withNamedCard();
    const rows = store.query(matching({ any: [{ regex: "ifood|petshop" }], exclude: [{ card: "cartao da ana" }, { cardId: saved.id }] }));
    assert.deepEqual(sortedIds(rows), ["b-ifood-pix", "c-ifood", "c-mercado"]);
  });

  it("flags the card conditions the same way the filter reads them", () => {
    const { store, saved } = withNamedCard();
    const match = normalizeMatch({ any: [{ accountType: "CREDIT", card: "cartao da ana" }, { cardId: saved.id, mcc: "742" }] });
    const bySql = store.query({ ...WIDE, match }).map((row) => row.id);
    const byJs = store.flagMatch(WIDE, match).filter(({ flags }) => evaluateFlags(conditionLayout(match), flags).matched).map(({ row }) => row.id);
    assert.deepEqual(byJs, bySql);
    assert.deepEqual(bySql, ["c-vet"]);
  });
});

describe("match: ANDed with the other filters", () => {
  const { store } = storeWithRows();

  it("narrows by categories", () => {
    const rows = store.query(matching({ any: [{ accountType: "CREDIT" }, { paymentMethod: "PIX" }] }, { categories: ["11000000"] }));
    assert.deepEqual(sortedIds(rows), ["b-late", "c-ifood", "c-mercado"]);
  });

  it("binds the category and match parameters in the order they appear", () => {
    const rows = store.query(matching({ any: [{ mcc: "5812" }] }, { categories: ["11000000"] }));
    assert.deepEqual(sortedIds(rows), ["c-ifood"]);
  });

  it("narrows by search and minAmountCents", () => {
    const rows = store.query(matching({ any: [{ accountType: "CREDIT" }] }, { search: { kind: "text", term: "IFOOD" }, minAmountCents: -5_000 }));
    assert.deepEqual(sortedIds(rows), ["c-ifood"]);
  });

  it("applies limit after the match: the two newest matching rows", () => {
    const rows = store.query(matching({ any: [{ accountType: "CREDIT" }] }, { limit: 2 }));
    assert.deepEqual(rows.map((row) => row.id), ["c-mercado", "c-99pop"]);
  });

  it("pages by keyset after the match", () => {
    const rows = store.query(matching({ any: [{ accountType: "CREDIT" }] }, { after: { localDate: "2026-05-22", id: "c-99pop" } }));
    assert.deepEqual(rows.map((row) => row.id), ["c-vet", "c-ifood"]);
  });
});

describe("match: the regex function", () => {
  it("fails the query on a pattern the policy refuses, instead of running it", () => {
    const { store } = storeWithRows();
    assert.throws(() => store.query({ ...WIDE, match: { any: [{ regex: "(a+)+$" }] } }), /Refused regex "\(a\+\)\+\$": uses a nested quantifier/u);
  });

  it("survives a second store on the same connection", () => {
    const { db } = storeWithRows();
    const second = createTransactionStore(db, fakeLogger());
    assert.deepEqual(sortedIds(second.query(matching({ any: [{ regex: "^uber" }] }))), ["b-uber"]);
  });
});

describe("match: the SQL combiner and the JS combiner over SQL flags select the same rows", () => {
  const { store } = storeWithRows();
  const EVERY_KIND: RawTransactionMatch = {
    any: [{
      category: "05000000", document: "12345678000190", cnpjRoot: "12345678", text: "PIX", regex: "loja",
      accountId: "acc-bank", accountType: "BANK", paymentMethod: "PIX", amount: { minAmountCents: -3_000 },
    }, { mcc: "5812" }],
  };
  const MATCHES: readonly { readonly name: string; readonly match: RawTransactionMatch }[] = [
    { name: "a single rule", match: { any: [{ paymentMethod: "PIX" }] } },
    { name: "an AND rule", match: { any: [{ regex: "ifood", paymentMethod: "PIX" }] } },
    { name: "three rules", match: { any: [{ mcc: "742" }, { text: "uber" }, { cnpjRoot: "12345678" }] } },
    { name: "an exclude on a nullable column", match: { any: [{ regex: "ifood" }], exclude: [{ paymentMethod: "PIX" }] } },
    { name: "two excludes", match: { any: [{ accountType: "CREDIT" }, { paymentMethod: "PIX" }], exclude: [{ mcc: "742" }, { document: "12345678901" }] } },
    { name: "a rule that matches nothing", match: { any: [{ text: "nothing like this" }, { category: "11000000" }] } },
    { name: "every kind at once", match: EVERY_KIND },
    { name: "card numbers, with none in an exclude", match: { any: [{ cardLastFour: "1111" }, { accountId: "acc-card", cardLastFour: "2222" }, { regex: "ifood" }], exclude: [{ cardLastFour: "none", accountType: "BANK" }] } },
    { name: "the delivery match", match: { any: [{ category: "11020000" }, { regex: "ifood|rappi" }, { regex: "ifood", paymentMethod: "PIX" }], exclude: [{ text: "ifood mercado" }] } },
  ];

  for (const { name, match } of MATCHES) {
    it(name, () => {
      const normalized = normalizeMatch(match);
      const bySql = store.query({ ...WIDE, match: normalized }).map((row) => row.id);
      const flagged = store.flagMatch(WIDE, normalized);
      const byJs = flagged.filter(({ flags }) => evaluateFlags(conditionLayout(normalized), flags).matched).map(({ row }) => row.id);
      assert.deepEqual(byJs, bySql);
      assert.ok(flagged.length > 0);
      for (const { flags } of flagged) {
        assert.equal(flags.length, conditionLayout(normalized).length);
        assert.ok(flags.every((flag) => typeof flag === "boolean"));
        assert.ok(flags.some((flag) => flag));
      }
    });
  }

  it("flags each condition of a partly met rule, and returns rows newest first", () => {
    const match = normalizeMatch({ any: [{ regex: "ifood", paymentMethod: "PIX" }] });
    const flagged = store.flagMatch(WIDE, match);
    assert.deepEqual(flagged.map(({ row, flags }) => ({ id: row.id, flags })), [
      { id: "b-late", flags: [false, true] },
      { id: "c-mercado", flags: [true, false] },
      { id: "c-ifood", flags: [true, false] },
      { id: "b-ifood-pix", flags: [true, true] },
      { id: "b-cpf", flags: [false, true] },
      { id: "b-other", flags: [false, true] },
      { id: "b-branch1", flags: [false, true] },
    ]);
  });

  it("returns no row whose only true flags belong to an exclude", () => {
    const flagged = store.flagMatch(WIDE, normalizeMatch({ any: [{ mcc: "742" }], exclude: [{ paymentMethod: "PIX" }] }));
    assert.deepEqual(flagged.map(({ row }) => row.id), ["c-vet"]);
  });

  it("keeps to the filter's accounts and dates, and ignores the filter's own match", () => {
    const filter: TransactionFilter = { ...WIDE, accountIds: ["acc-card"], from: "2026-05-21", to: "2026-05-22", match: normalizeMatch({ any: [{ text: "nothing" }] }) };
    const flagged = store.flagMatch(filter, normalizeMatch({ any: [{ amount: { maxAmountCents: 0 } }] }));
    assert.deepEqual(flagged.map(({ row }) => row.id), ["c-99pop", "c-vet"]);
  });
});
