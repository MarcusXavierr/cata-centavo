import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Account } from "../../../src/core/account.ts";
import type { SpendingGroupStore } from "../../../src/core/contracts.ts";
import { spendingGroupNameKey } from "../../../src/core/spending-groups.ts";
import type { Transaction } from "../../../src/core/transaction.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { handleGetSpendingGroupsStatus } from "../../../src/mcp/tools/spending-groups-status.ts";
import { handleSummarizeTransactions } from "../../../src/mcp/tools/transactions.ts";
import { creditCard } from "../../fakes/card-spending.ts";
import { account, connection } from "../../fakes/fake-bank.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import { fakeSource, type FakeSource } from "../../fakes/fake-source.ts";
import { fixedClock } from "../../fakes/fixed-clock.ts";
import { tx } from "../../fakes/transaction-builder.ts";

/** A connection and when it last synced; `null` for never. */
type Conn = { readonly id: string; readonly synced: string | null };

/** What a row says and where it sits: `acc-<conn>` (checking) or `card-<conn>`, `conn-1` by default. */
type Spec = { readonly description: string; readonly conn?: string; readonly card?: boolean; readonly fields?: Partial<Transaction> };

function row(id: string, localDate: string, amountCents: number, spec: Spec): Transaction {
  const conn = spec.conn ?? "conn-1";
  const descriptionNorm = spec.description;
  const fields = spec.fields ?? {};
  let accountFields: Partial<Transaction> = { accountId: `acc-${conn}` };
  if (spec.card === true) {
    accountFields = { accountId: `card-${conn}`, accountType: "CREDIT", accountSubtype: "CREDIT_CARD" };
  }
  return tx({ id, connectionId: conn, localDate, occurredAt: `${localDate}T15:00:00.000Z`, amountCents, description: descriptionNorm, descriptionNorm, categoryId: "11000000", ...accountFields, ...fields });
}

const YESTERDAY_SYNC = "2026-12-14T12:00:00.000Z";

type StatusDeps = ToolDeps & { readonly source: FakeSource; readonly spendingGroups: SpendingGroupStore };

type DepsOptions = {
  readonly today?: string;
  readonly conns?: readonly Conn[];
  readonly unreachable?: Readonly<Record<string, Error>>;
};

function accountsOf(conn: Conn): readonly Account[] {
  let lastUpdatedAt: Date | null = null;
  if (conn.synced !== null) {
    lastUpdatedAt = new Date(conn.synced);
  }
  return [account(`acc-${conn.id}`, { connectionId: conn.id, lastUpdatedAt }), { ...creditCard(`card-${conn.id}`), connectionId: conn.id, lastUpdatedAt }];
}

function statusDeps(rows: readonly Transaction[], options: DepsOptions = {}): StatusDeps {
  const conns = options.conns ?? [{ id: "conn-1", synced: YESTERDAY_SYNC }];
  const transactions: Record<string, Transaction[]> = {};
  for (const entry of rows) {
    transactions[entry.accountId] = [...(transactions[entry.accountId] ?? []), entry];
  }
  const source = fakeSource({
    connections: conns.map(({ id }) => connection(id)),
    accounts: Object.fromEntries(conns.map((conn) => [conn.id, accountsOf(conn)])),
    transactions,
    ...(options.unreachable === undefined ? {} : { unreachable: options.unreachable }), // eslint-disable-line no-restricted-syntax -- optional field under exactOptionalPropertyTypes
  });
  const spendingGroups = source.spendingGroups;
  assert.ok(spendingGroups !== undefined);
  return {
    source,
    reader: source.reader,
    writer: source.writer,
    spendingGroups,
    clock: fixedClock(new Date(`${options.today ?? "2026-12-15"}T15:00:00.000Z`)),
    log: fakeLogger(),
  };
}

function saveGroup(deps: StatusDeps, name: string, match: unknown, monthlyLimitCents: number | null = null): string {
  return deps.spendingGroups.insert({ name, nameKey: spendingGroupNameKey(name), purpose: `Tracking ${name}`, matchJson: JSON.stringify(match), monthlyLimitCents }).id;
}

function insertRaw(deps: StatusDeps, id: string, name: string, matchJson: string): void {
  deps.source.db.prepare(`INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
    VALUES (?, ?, ?, 'p', ?, 3000, 'then', 'then')`).run(id, name, spendingGroupNameKey(name), matchJson);
}

function textOf(result: CallToolResult): string {
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  return first.text;
}

type Group = Record<string, unknown> & { readonly name: string };
type Status = Record<string, unknown> & { readonly groups: readonly Group[] };

async function status(deps: ToolDeps, input: Record<string, unknown> = {}): Promise<Status> {
  const result = await handleGetSpendingGroupsStatus(deps, input);
  assert.notEqual(result.isError, true, textOf(result));
  assert.doesNotMatch(textOf(result), /null/u);
  return JSON.parse(textOf(result)) as Status;
}

function groupNamed(payload: Status, name: string): Group {
  const found = payload.groups.find((group) => group.name === name);
  assert.ok(found !== undefined, name);
  return found;
}

async function summarySpent(deps: ToolDeps, startDate: string, endDate: string, match: unknown): Promise<string> {
  const result = await handleSummarizeTransactions(deps, { startDate, endDate, match, cardsBy: "date" });
  assert.notEqual(result.isError, true, textOf(result));
  return String((JSON.parse(textOf(result)) as Record<string, unknown>)["spent"]);
}

const MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
const BAKERY = { any: [{ text: "padaria" }] };

/** A salary in May opens the connection's history; then one bakery purchase of R$ 255 on the 3rd of every month, December included. */
const EARLY_EACH_MONTH: readonly Transaction[] = [
  row("opening", "2026-05-05", 500_000, { description: "SALARIO", fields: { categoryId: "01000000" } }),
  ...MONTHS.map((month) => row(`bakery-${month}`, `${month}-03`, -25_500, { description: "PADARIA PAO QUENTE", card: true })),
];

describe("getSpendingGroupsStatus: the month's facts", () => {
  it("reports one early purchase as spent against the limit, the largest row, and each earlier month by this day", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    const id = saveGroup(deps, "Padaria", BAKERY, 30_000);
    const payload = await status(deps);
    assert.equal(payload["month"], "2026-12");
    assert.equal(payload["asOf"], "2026-12-15");
    assert.equal(payload["daysElapsed"], 15);
    assert.equal(payload["daysInMonth"], 31);
    const group = groupNamed(payload, "Padaria");
    assert.equal(group["id"], id);
    assert.equal(group["purpose"], "Tracking Padaria");
    assert.equal(group["spent"], "255.00");
    assert.equal(group["rows"], 1);
    assert.deepEqual(group["limit"], { amount: "300.00", usedPercent: "85.0", remaining: "45.00", status: "approaching" });
    assert.deepEqual(group["largest"], { id: "bakery-2026-12", date: "2026-12-03", description: "PADARIA PAO QUENTE", amount: "-255.00", sharePercent: "100.0" });
    assert.deepEqual(group["byThisDay"], ["2026-11", "2026-10", "2026-09", "2026-08", "2026-07", "2026-06"].map((month) => ({ month, spent: "255.00", monthTotal: "255.00" })));
    assert.ok(!("vsAverage" in group));
    assert.ok(!("saved" in group));
    assert.deepEqual(group["dataThrough"], [{ connectionId: "conn-1", through: "2026-12-13" }]);
    assert.ok(!("staleConnections" in group));
  });

  it("calls exactly the limit approaching and one cent over it over, and sorts over, approaching, ok, no limit", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    saveGroup(deps, "Sem limite", BAKERY);
    saveGroup(deps, "Tranquilo", BAKERY, 100_000);
    saveGroup(deps, "Padaria", BAKERY, 30_000);
    saveGroup(deps, "Exato", BAKERY, 25_500);
    saveGroup(deps, "Acima", BAKERY, 25_499);
    const payload = await status(deps);
    assert.deepEqual(payload.groups.map(({ name }) => name), ["Acima", "Exato", "Padaria", "Tranquilo", "Sem limite"]);
    assert.equal((groupNamed(payload, "Exato")["limit"] as Record<string, unknown>)["status"], "approaching");
    assert.deepEqual(groupNamed(payload, "Acima")["limit"], { amount: "254.99", usedPercent: "100.0", remaining: "-0.01", status: "over" });
    assert.equal((groupNamed(payload, "Tranquilo")["limit"] as Record<string, unknown>)["status"], "ok");
  });

  it("compares a group without a limit with its average over the three previous months", async () => {
    const deps = statusDeps([...EARLY_EACH_MONTH, row("bakery-extra", "2026-12-05", -5_100, { description: "PADARIA PAO QUENTE", card: true })]);
    saveGroup(deps, "Sem limite", BAKERY);
    const group = groupNamed(await status(deps), "Sem limite");
    assert.ok(!("limit" in group));
    assert.deepEqual(group["vsAverage"], { previousMonths: 3, average: "255.00", changePercent: "20.0" });
  });

  it("shows money set aside as saved and leaves it out of spent and the limit", async () => {
    const deps = statusDeps([
      ...EARLY_EACH_MONTH,
      row("pot-in", "2026-12-07", -7_000, { description: "DINHEIRO RESERVADO META", fields: { categoryId: "05060000", operationType: "TRANSFERENCIA_SALDO_RESERVADO" } }),
    ]);
    saveGroup(deps, "Padaria", { any: [{ text: "padaria" }, { text: "dinheiro reservado" }] }, 30_000);
    const group = groupNamed(await status(deps), "Padaria");
    assert.equal(group["spent"], "255.00");
    assert.deepEqual(group["saved"], { deposited: "70.00", withdrawn: "0.00", net: "70.00" });
    assert.equal((group["limit"] as Record<string, unknown>)["usedPercent"], "85.0");
  });

  it("leaves a card bill payment out of spent, the way summarizeTransactions does", async () => {
    const match = { any: [{ text: "pagamento fatura" }, { text: "padaria" }] };
    const deps = statusDeps([
      ...EARLY_EACH_MONTH,
      row("bill-pay", "2026-12-05", -50_000, { description: "PAGAMENTO FATURA", fields: { categoryId: "05100000" } }),
      row("bill-pay-in", "2026-12-07", 50_000, { description: "PAGAMENTO FATURA RECEBIDO", card: true, fields: { categoryId: "05100000" } }),
    ]);
    saveGroup(deps, "Padaria", match);
    const group = groupNamed(await status(deps), "Padaria");
    assert.equal(group["spent"], "255.00");
    assert.equal(group["spent"], await summarySpent(deps, "2026-12-01", "2026-12-31", match));
  });

  it("equals summarizeTransactions by purchase date for the current month and for a past one", async () => {
    const match = { any: [{ text: "padaria" }], exclude: [{ amount: { maxAmountCents: -30_000 } }] };
    const deps = statusDeps([...EARLY_EACH_MONTH, row("bakery-big", "2026-11-20", -40_000, { description: "PADARIA PAO QUENTE" }), row("bakery-nov", "2026-11-21", -1_234, { description: "PADARIA PAO QUENTE" })]);
    saveGroup(deps, "Padaria", match);
    assert.equal(groupNamed(await status(deps), "Padaria")["spent"], await summarySpent(deps, "2026-12-01", "2026-12-31", match));
    const november = await status(deps, { month: "2026-11" });
    assert.equal(november["asOf"], "2026-11-30");
    assert.equal(november["daysElapsed"], 30);
    assert.equal(groupNamed(november, "Padaria")["spent"], await summarySpent(deps, "2026-11-01", "2026-11-30", match));
    assert.equal(groupNamed(november, "Padaria")["spent"], "267.34");
  });

  it("takes the data-through day from the last sync, not from the newest row", async () => {
    const deps = statusDeps([row("opening", "2026-05-05", 500_000, { description: "SALARIO", fields: { categoryId: "01000000" } }), row("bakery", "2026-11-30", -1_000, { description: "PADARIA" })]);
    saveGroup(deps, "Padaria", BAKERY);
    assert.deepEqual(groupNamed(await status(deps), "Padaria")["dataThrough"], [{ connectionId: "conn-1", through: "2026-12-13" }]);
  });

  it("lists a stale connection holding rows of the group, with its reason", async () => {
    const deps = statusDeps(
      [...EARLY_EACH_MONTH, row("old-bakery", "2026-03-10", -1_000, { description: "PADARIA", conn: "conn-2" })],
      { conns: [{ id: "conn-1", synced: YESTERDAY_SYNC }, { id: "conn-2", synced: "2026-09-01T12:00:00.000Z" }] },
    );
    saveGroup(deps, "Padaria", BAKERY);
    const group = groupNamed(await status(deps), "Padaria");
    assert.deepEqual(group["staleConnections"], [{ connectionId: "conn-2", lastUpdatedAt: "2026-09-01T12:00:00.000Z", reason: "no sync for 105 days (stale after 7)" }]);
  });

  it("reads only the groups named, and refuses an unknown name listing the saved ones", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    saveGroup(deps, "Padaria", BAKERY);
    saveGroup(deps, "Mercado", { any: [{ text: "mercado" }] });
    assert.deepEqual((await status(deps, { groups: ["padaria"] })).groups.map(({ name }) => name), ["Padaria"]);
    const unknown = await handleGetSpendingGroupsStatus(deps, { groups: ["Carro"] });
    assert.equal(unknown.isError, true);
    assert.match(textOf(unknown), /No spending group named "Carro"\. Saved groups: Mercado, Padaria\./u);
  });

  it("refuses a month after the current one", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    const result = await handleGetSpendingGroupsStatus(deps, { month: "2027-01" });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /month/u);
  });

  it("reports an unavailable connection with a notice instead of refusing", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH, { conns: [{ id: "conn-1", synced: YESTERDAY_SYNC }, { id: "conn-2", synced: YESTERDAY_SYNC }], unreachable: { "conn-2": new Error("bank down") } });
    saveGroup(deps, "Padaria", BAKERY, 30_000);
    const payload = await status(deps);
    assert.equal(groupNamed(payload, "Padaria")["spent"], "255.00");
    assert.equal((payload["unavailable"] as readonly Record<string, unknown>[])[0]?.["connectionId"], "conn-2");
    assert.match(String(payload["notice"]), /conn-2/u);
  });
});

describe("getSpendingGroupsStatus: each group on its own", () => {
  it("reports broken groups with a problem and no numbers while the valid one is complete", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    saveGroup(deps, "Padaria", BAKERY, 30_000);
    insertRaw(deps, "grp_regex", "Regex", '{"any":[{"regex":"(a+)+"}]}');
    insertRaw(deps, "grp_gone", "Sumida", '{"any":[{"accountId":"acc-gone"}]}');
    const payload = await status(deps);
    assert.deepEqual(payload.groups.map(({ name }) => name), ["Padaria", "Regex", "Sumida"]);
    assert.equal(groupNamed(payload, "Padaria")["spent"], "255.00");
    const regex = groupNamed(payload, "Regex");
    assert.match(String(regex["problem"]), /^match\.any\.0\.regex /u);
    assert.ok(!("spent" in regex) && !("limit" in regex));
    assert.deepEqual(groupNamed(payload, "Sumida"), { id: "grp_gone", name: "Sumida", purpose: "p", problem: "match.any.0.accountId is not one of the connected accounts" });
  });

  it("turns a query that throws into that group's problem", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    saveGroup(deps, "Padaria", BAKERY);
    saveGroup(deps, "Boom", { any: [{ regex: "boom" }] });
    const reader = deps.source.reader;
    const throwing = {
      ...reader,
      query: (filter: Parameters<typeof reader.query>[0]) => {
        if (filter.match?.any[0]?.regex === "boom") {
          throw new Error("regex refused by the database");
        }
        return reader.query(filter);
      },
    };
    const payload = await status({ ...deps, reader: throwing });
    assert.equal(groupNamed(payload, "Boom")["problem"], "Cannot evaluate: regex refused by the database");
    assert.equal(groupNamed(payload, "Padaria")["spent"], "255.00");
  });
});
