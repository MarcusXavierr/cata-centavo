import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  cardBucket,
  cardBucketKey,
  CARD_TYPES,
  isCardType,
  isHolderCard,
  markNamedCards,
  matchNamesCard,
  renameCardInMatchJson,
  type NamedCard,
} from "../../src/core/cards.ts";
import { account } from "../fakes/fake-bank.ts";
import { derived } from "../fakes/transaction-builder.ts";

const ANA: NamedCard = {
  id: "card_aaaaaaaaaaaa",
  name: "Cartão da Ana",
  type: CARD_TYPES.additional,
  members: [{ accountId: "card-a", lastFour: "2222" }, { accountId: "card-a", lastFour: "3333" }],
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:00:00.000Z",
};

describe("isCardType", () => {
  it("accepts the three types and nothing else", () => {
    assert.deepEqual(["titular", "adicional", "virtual", "Adicional", "additional", ""].map(isCardType), [true, true, true, false, false, false]);
  });
});

describe("markNamedCards", () => {
  it("stamps the named card on rows whose account and last four are a member, and only those", () => {
    const rows = [
      derived({ id: "ana", accountId: "card-a", cardLastFour: "2222" }),
      derived({ id: "ana-2", accountId: "card-a", cardLastFour: "3333" }),
      derived({ id: "holder", accountId: "card-a", cardLastFour: "1111" }),
      derived({ id: "other-account", accountId: "card-b", cardLastFour: "2222" }),
      derived({ id: "no-number", accountId: "card-a", cardLastFour: null }),
    ];
    const stamped = markNamedCards(rows, [ANA]);
    assert.deepEqual(stamped.map((row) => [row.id, row.namedCard]), [
      ["ana", { id: ANA.id, name: ANA.name, type: "adicional" }],
      ["ana-2", { id: ANA.id, name: ANA.name, type: "adicional" }],
      ["holder", undefined],
      ["other-account", undefined],
      ["no-number", undefined],
    ]);
    assert.ok(!("namedCard" in (stamped[2] ?? {})));
  });

  it("returns the rows as they are when no card is named", () => {
    const rows = [derived({ id: "ana", accountId: "card-a", cardLastFour: "2222" })];
    assert.equal(markNamedCards(rows, []), rows);
  });
});

describe("isHolderCard", () => {
  const card = account("card-a", { type: "CREDIT", credit: { limitCents: 1, availableLimitCents: 1, balanceCloseDate: null, balanceDueDate: null, brand: null, holderLastFour: "1111" } });

  it("is the card whose last four are the account's own", () => {
    assert.equal(isHolderCard(card, "1111"), true);
    assert.equal(isHolderCard(card, "2222"), false);
  });

  it("is never the no-number bucket, nor any card of an account without credit details", () => {
    assert.equal(isHolderCard(card, null), false);
    assert.equal(isHolderCard(account("chk"), "1111"), false);
    assert.equal(isHolderCard(undefined, "1111"), false);
  });
});

describe("references to a named card in a stored match", () => {
  const byName = JSON.stringify({ any: [{ card: "cartao da ana" }, { regex: "x" }], exclude: [{ card: "cartao da ana", mcc: "1" }] });
  const byId = JSON.stringify({ any: [{ cardId: ANA.id }] });
  const unrelated = JSON.stringify({ any: [{ card: "cartao do bia" }, { text: "CARTAO DA ANA" }] });

  it("renames every rule naming the old key, in any and in exclude", () => {
    assert.equal(renameCardInMatchJson(byName, "cartao da ana", "cartao da bia"), JSON.stringify({ any: [{ card: "cartao da bia" }, { regex: "x" }], exclude: [{ card: "cartao da bia", mcc: "1" }] }));
  });

  it("leaves a match that never names the card alone, and says so with null", () => {
    assert.equal(renameCardInMatchJson(unrelated, "cartao da ana", "cartao da bia"), null);
    assert.equal(renameCardInMatchJson(byId, "cartao da ana", "cartao da bia"), null);
  });

  it("finds a match naming the card by name or by id", () => {
    assert.equal(matchNamesCard(byName, { nameKey: "cartao da ana", id: ANA.id }), true);
    assert.equal(matchNamesCard(byId, { nameKey: "cartao da ana", id: ANA.id }), true);
    assert.equal(matchNamesCard(unrelated, { nameKey: "cartao da ana", id: ANA.id }), false);
  });
});

describe("the card bucket key", () => {
  const CASES = [
    { name: "a named card", row: { accountId: "card-a", cardLastFour: "2222", namedCard: { id: ANA.id, name: ANA.name, type: ANA.type } }, bucket: { kind: "named", cardId: ANA.id } },
    { name: "a card nobody named", row: { accountId: "card-a", cardLastFour: "1111" }, bucket: { kind: "card", accountId: "card-a", lastFour: "1111" } },
    { name: "a row without a card number", row: { accountId: "chk", cardLastFour: null }, bucket: { kind: "card", accountId: "chk", lastFour: null } },
  ] as const;

  for (const { name, row, bucket } of CASES) {
    it(`round-trips ${name}`, () => {
      assert.deepEqual(cardBucket(cardBucketKey(row)), bucket);
    });
  }

  it("keeps the same number on two accounts apart", () => {
    assert.notEqual(cardBucketKey({ accountId: "card-a", cardLastFour: "1111" }), cardBucketKey({ accountId: "card-b", cardLastFour: "1111" }));
  });

  it("refuses a key it did not write", () => {
    for (const key of ['"card-a"', JSON.stringify(["other", "x"]), JSON.stringify(["card", 1, "1111"]), JSON.stringify(["named"]), JSON.stringify(["card", "a", "1111", "x"])]) {
      assert.throws(() => cardBucket(key), /not a card bucket key/u, key);
    }
    assert.throws(() => cardBucket("card-a"), SyntaxError);
  });
});
