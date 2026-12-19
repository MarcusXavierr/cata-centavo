import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Account } from "../../src/core/account.ts";
import { aggregate } from "../../src/core/aggregate.ts";
import type { Connection, OwnerIdentity } from "../../src/core/contracts.ts";
import type { Transaction } from "../../src/core/transaction.ts";
import { createTransactionReader, type TransactionReader } from "../../src/core/transactions.ts";
import { createCategoryWriter } from "../../src/storage/categories.ts";
import { openDatabase } from "../../src/storage/db.ts";
import { CACHE_MIGRATIONS } from "../../src/storage/migrations.ts";
import { createTransactionStore } from "../../src/storage/transactions.ts";
import { toFailure } from "../../src/pluggy/errors.ts";
import { account, connection, fakeBank, type FakeBankOptions } from "../fakes/fake-bank.ts";
import { fakeLogger } from "../fakes/fake-logger.ts";
import { tx } from "../fakes/transaction-builder.ts";

const OWNER = "12345678909";
const OWNER_CNPJ = "12345678000190";
const OWNER_IDENTITY: OwnerIdentity = { document: OWNER, documentType: "CPF", taxNumber: null };
const WIDE = { accountIds: ["acc-1"], from: "2000-01-01", to: "2100-01-01" } as const;
const TODAY = "2026-12-14";

/** One connection, one bank account, real SQLite on both schemas. */
function world(db: DatabaseSync = freshDb()) {
  const log = fakeLogger();
  const store = createTransactionStore(db, fakeLogger());
  const writer = createCategoryWriter(db);
  const connect = (options: Pick<FakeBankOptions, "identities" | "unreachableIdentity">, rows: readonly Transaction[], syncedAt: string): TransactionReader => {
    const stamp = new Date(syncedAt);
    const conn: Connection = connection("conn-1", { lastUpdatedAt: stamp });
    const acc: Account = account("acc-1", { connectionId: "conn-1", lastUpdatedAt: stamp });
    const bank = fakeBank({ ...options, connections: [conn], accounts: { "conn-1": [acc] }, transactions: { "acc-1": rows } });
    return createTransactionReader({ bank, store, toFailure, log, clock: { now: () => new Date(`${TODAY}T12:00:00.000Z`) } });
  };
  const rows = () => store.query(WIDE);
  const row = (id: string) => rows().find((candidate) => candidate.id === id);
  return { db, log, store, writer, connect, rows, row };
}

function freshDb(): DatabaseSync {
  return openDatabase({ path: ":memory:", migrations: CACHE_MIGRATIONS, policy: "rebuild" });
}

const ownTransfer = tx({ id: "own", amountCents: -50_000, document: OWNER, categoryId: "05000000", paymentMethod: "PIX" });

describe("self-transfers by the owner's CPF (precedence and failure)", () => {
  it("an own-CPF row resolves to the group with no subcategory, even over a finer Pluggy leaf, and stays out of spent", async () => {
    const w = world();
    const leafy = tx({ id: "own-pix", amountCents: -20_000, document: OWNER, categoryId: "05070000", paymentMethod: "PIX" });
    await w.connect({ identities: { "conn-1": OWNER_IDENTITY } }, [leafy], "2026-12-10T00:00:00.000Z").load(["conn-1"]);

    assert.deepEqual([w.row("own-pix")?.category, w.row("own-pix")?.categorySrc, w.row("own-pix")?.subcategory], ["04000000", "identity", null]);
    assert.equal(w.row("own-pix")?.categoryId, "05070000");
    assert.equal(aggregate(w.rows(), TODAY).spentCents, 0);
  });

  it("a manual correction on the row wins over identity and counts as spending again", async () => {
    const w = world();
    await w.connect({ identities: { "conn-1": OWNER_IDENTITY } }, [ownTransfer], "2026-12-10T00:00:00.000Z").load(["conn-1"]);
    assert.equal(w.row("own")?.categorySrc, "identity");
    assert.equal(aggregate(w.rows(), TODAY).spentCents, 0);

    w.writer.setCategory(["own"], "07000000");

    assert.deepEqual([w.row("own")?.category, w.row("own")?.categorySrc], ["07000000", "override"]);
    assert.equal(aggregate(w.rows(), TODAY).spentCents, 50_000);
  });

  it("a manual counterparty rule for the owner's own CPF wins over identity", async () => {
    const w = world();
    await w.connect({ identities: { "conn-1": OWNER_IDENTITY } }, [ownTransfer], "2026-12-10T00:00:00.000Z").load(["conn-1"]);

    w.writer.setCounterpartyCategory(OWNER, "07000000");

    assert.deepEqual([w.row("own")?.category, w.row("own")?.categorySrc], ["07000000", "counterparty"]);
  });

  it("walks on when identity fails, warns, and keeps the CPF stored on an earlier load", async () => {
    const w = world();
    await w.connect({ identities: { "conn-1": OWNER_IDENTITY } }, [ownTransfer], "2026-12-10T00:00:00.000Z").load(["conn-1"]);
    const later = tx({ id: "later", amountCents: -20_000, document: OWNER, categoryId: "05000000" });

    await w.connect({ unreachableIdentity: ["conn-1"] }, [ownTransfer, later], "2026-12-12T00:00:00.000Z").load(["conn-1"]);

    assert.deepEqual(w.rows().map((candidate) => [candidate.id, candidate.categorySrc]).sort(), [["later", "identity"], ["own", "identity"]]);
    const warning = w.log.lines.find((line) => line.level === "warn");
    assert.equal(warning?.message, "Identity unavailable, self-transfers by CPF use what is stored");
    assert.equal(warning?.fields["connectionId"], "conn-1");
  });

  it("stores nothing for a CNPJ identity, so an own-CNPJ row keeps its Pluggy category", async () => {
    const w = world();
    const toCompany = tx({ id: "company", amountCents: -10_000, document: OWNER_CNPJ, categoryId: "05000000" });

    await w.connect({ identities: { "conn-1": { document: OWNER_CNPJ, documentType: "CNPJ", taxNumber: null } } }, [toCompany], "2026-12-10T00:00:00.000Z").load(["conn-1"]);

    assert.deepEqual([w.row("company")?.category, w.row("company")?.categorySrc], ["05000000", "pluggy"]);
    assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM userdata.owner_documents").get()?.["n"], 0);
  });

  it("still recognises an own-CPF row once enrichment is gone, and keeps it out of spent", async () => {
    const w = world();
    const bare = tx({ id: "bare", amountCents: -30_000, document: OWNER, categoryId: null });
    const other = tx({ id: "other", amountCents: -10_000, document: "98765432100", categoryId: null });

    await w.connect({ identities: { "conn-1": OWNER_IDENTITY } }, [bare, other], "2026-12-10T00:00:00.000Z").load(["conn-1"]);

    assert.deepEqual([w.row("bare")?.category, w.row("bare")?.categorySrc], ["04000000", "identity"]);
    assert.equal(aggregate(w.rows(), TODAY).spentCents, 10_000);
  });

  it("recognises the owner's CPF whichever connection reported it", async () => {
    const w = world();
    w.store.rememberOwner("conn-9", OWNER);

    await w.connect({}, [ownTransfer], "2026-12-10T00:00:00.000Z").load(["conn-1"]);

    assert.equal(w.row("own")?.categorySrc, "identity");
  });

  it("replaces a connection's stored CPF when identity answers with a new one", async () => {
    const w = world();
    w.store.rememberOwner("conn-1", "11122233344");

    await w.connect({ identities: { "conn-1": OWNER_IDENTITY } }, [ownTransfer], "2026-12-10T00:00:00.000Z").load(["conn-1"]);

    const stored = w.db.prepare("SELECT connection_id, document FROM userdata.owner_documents").all().map((entry) => ({ ...entry }));
    assert.deepEqual(stored, [{ connection_id: "conn-1", document: OWNER }]);
  });

  it("leaves rows without a document to the other branches", async () => {
    const w = world();
    const noDocument = tx({ id: "plain", amountCents: -1_000, document: null, categoryId: "05000000" });

    await w.connect({ identities: { "conn-1": OWNER_IDENTITY } }, [noDocument], "2026-12-10T00:00:00.000Z").load(["conn-1"]);

    assert.equal(w.row("plain")?.categorySrc, "pluggy");
  });
});
