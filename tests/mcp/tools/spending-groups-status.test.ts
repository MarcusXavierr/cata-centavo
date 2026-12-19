import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { Account } from "../../../src/core/account.ts";
import { addDays, addMonths } from "../../../src/core/calendar.ts";
import { daysBetween } from "../../../src/core/date.ts";
import type { SpendingGroupStore } from "../../../src/core/contracts.ts";
import { nameKey } from "../../../src/core/name-key.ts";
import type { Transaction } from "../../../src/core/transaction.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { GET_SPENDING_GROUPS_STATUS_DESCRIPTION, handleGetSpendingGroupsStatus } from "../../../src/mcp/tools/spending-groups-status.ts";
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
  return deps.spendingGroups.insert({ name, nameKey: nameKey(name), purpose: `Tracking ${name}`, matchJson: JSON.stringify(match), monthlyLimitCents }).id;
}

function insertRaw(deps: StatusDeps, id: string, name: string, matchJson: string): void {
  deps.source.db.prepare(`INSERT INTO userdata.spending_groups (id, name, name_key, purpose, match_json, monthly_limit_cents, created_at, updated_at)
    VALUES (?, ?, ?, 'p', ?, 3000, 'then', 'then')`).run(id, name, nameKey(name), matchJson);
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

  it("reports a group whose saved card name or id no saved card has as a problem", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    insertRaw(deps, "grp_name", "Por nome", '{"any":[{"card":"cartao da ana"}]}');
    insertRaw(deps, "grp_id", "Por id", '{"any":[{"cardId":"card_0123456789ab"}]}');
    const payload = await status(deps);
    assert.deepEqual(groupNamed(payload, "Por nome"), { id: "grp_name", name: "Por nome", purpose: "p", problem: "match.any.0.card is not a named card; listCards shows them" });
    assert.deepEqual(groupNamed(payload, "Por id"), { id: "grp_id", name: "Por id", purpose: "p", problem: "match.any.0.cardId is not a named card; listCards shows them" });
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

type Projection = Record<string, unknown> & {
  readonly available: boolean;
  readonly scheduledUpcoming: { readonly total: string; readonly items: readonly Record<string, unknown>[] };
  readonly usualVariableRest?: Record<string, unknown>;
};

function projectionOf(group: Group): Projection {
  const projection = group["projection"] as Projection | undefined;
  assert.ok(projection !== undefined, `${group.name} has no projection`);
  return projection;
}

const OPENING = row("opening", "2026-05-05", 500_000, { description: "SALARIO", fields: { categoryId: "01000000" } });

describe("getSpendingGroupsStatus: the projection", () => {
  it("projects one early purchase a month at what was spent, with no pace, and keeps the status from spending", async () => {
    const deps = statusDeps(EARLY_EACH_MONTH);
    saveGroup(deps, "Padaria", BAKERY, 30_000);
    const group = groupNamed(await status(deps), "Padaria");
    const projection = projectionOf(group);
    assert.equal(projection.available, true);
    assert.equal(projection["cutoff"], "2026-12-13");
    assert.equal(projection["monthsUsed"], 6);
    assert.deepEqual(projection.usualVariableRest, { median: "0.00", min: "0.00", max: "0.00" });
    assert.equal(projection["committed"], "255.00");
    assert.equal(projection["expected"], "255.00");
    assert.ok(!("incomplete" in projection));
    assert.equal((group["limit"] as Record<string, unknown>)["status"], "approaching");
  });

  it("projects a group that spends every day above its limit while its status stays ok", async () => {
    const days = Array.from({ length: daysBetween("2026-06-01", "2026-12-15") + 1 }, (_unused, index) => addDays("2026-06-01", index));
    const deps = statusDeps([OPENING, ...days.map((date, index) => row(`cafe-${date}`, date, -1_000 - (index % 3), { description: "CAFE DA ESQUINA" }))]);
    saveGroup(deps, "Cafe", { any: [{ text: "cafe" }] }, 30_000);
    const group = groupNamed(await status(deps), "Cafe");
    const limit = group["limit"] as Record<string, unknown>;
    assert.equal(limit["status"], "ok");
    assert.ok(Number(group["spent"]) < 300 && Number(group["spent"]) > 140);
    assert.ok(Number(projectionOf(group)["expected"]) > 300, String(projectionOf(group)["expected"]));
  });

  it("counts an instalment once: projected while pending, then in spent once it posts", async () => {
    const plan = (number: number, date: string) => row(`inst-${String(number)}`, date, -10_000, { description: "LOJA X", card: true, fields: { instalmentNumber: number, instalmentTotal: 10, occurredAt: `${date}T13:00:00.000Z` } });
    const rows = [OPENING, plan(3, "2026-10-20"), plan(4, "2026-11-20")];
    const deps = statusDeps(rows);
    saveGroup(deps, "Loja", { any: [{ text: "loja x" }] });
    const before = groupNamed(await status(deps), "Loja");
    const pending = projectionOf(before);
    assert.equal(before["spent"], "0.00");
    assert.deepEqual(pending.scheduledUpcoming.items, [{ source: "instalment", description: "LOJA X 05/10", amount: "100.00", expectedOn: "2026-12-20" }]);
    assert.deepEqual(pending.usualVariableRest, { median: "0.00", min: "0.00", max: "0.00" });
    assert.equal(pending["committed"], "100.00");
    assert.equal(pending["expected"], "100.00");

    const posted = statusDeps([...rows, plan(5, "2026-12-20")], { today: "2026-12-21", conns: [{ id: "conn-1", synced: "2026-12-20T12:00:00.000Z" }] });
    saveGroup(posted, "Loja", { any: [{ text: "loja x" }] });
    const after = groupNamed(await status(posted), "Loja");
    assert.equal(after["spent"], "100.00");
    assert.deepEqual(projectionOf(after).scheduledUpcoming.items, []);
    assert.equal(projectionOf(after)["expected"], "100.00");
  });

  it("counts a fee billed as a restarting instalment counter once, as a recurring charge", async () => {
    const months = Array.from({ length: 17 }, (_unused, index) => addMonths("2025-07", index));
    const fee = months.map((month, index) => row(`fee-${month}`, `${month}-08`, -1_500, {
      description: "ANUIDADE CARTAO",
      card: true,
      fields: { instalmentNumber: (index % 12) + 1, instalmentTotal: 12, occurredAt: `${month}-08T13:00:00.000Z` },
    }));
    const deps = statusDeps([row("opening-2025", "2025-06-05", 500_000, { description: "SALARIO", fields: { categoryId: "01000000" } }), ...fee]);
    saveGroup(deps, "Anuidade", { any: [{ text: "anuidade" }] });
    const projection = projectionOf(groupNamed(await status(deps), "Anuidade"));
    assert.deepEqual(projection.scheduledUpcoming.items.map(({ source, expectedOn }) => ({ source, expectedOn })), [{ source: "recurring", expectedOn: "2026-12-08" }]);
    assert.equal(projection["committed"], "15.00");
  });

  it("puts a recurring charge that has not come yet in committed, late once its day has passed", async () => {
    const streaming = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((month) => row(`stream-${month}`, `${month}-10`, -3_990, { description: "STREAMING PLUS", card: true }));
    const deps = statusDeps([OPENING, ...streaming, row("bakery", "2026-12-03", -2_000, { description: "PADARIA", card: true })]);
    saveGroup(deps, "Casa", { any: [{ text: "streaming" }, { text: "padaria" }] });
    const projection = projectionOf(groupNamed(await status(deps), "Casa"));
    assert.deepEqual(projection.scheduledUpcoming.items, [{ source: "recurring", description: "STREAMING PLUS", amount: "39.90", expectedOn: "2026-12-10", late: true }]);
    assert.equal(projection.scheduledUpcoming.total, "39.90");
    assert.equal(projection["committed"], "59.90");
    assert.deepEqual(projection.usualVariableRest, { median: "0.00", min: "0.00", max: "0.00" });
  });

  it("measures the rest of the month from the day after a connection three days behind", async () => {
    const on12th = [-1_900, -2_000, -2_100, -1_950, -2_050, -2_000];
    const history = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].flatMap((month, index) => [
      row(`d11-${month}`, `${month}-11`, -1_000 - index, { description: "MERCADO BOM" }),
      row(`d12-${month}`, `${month}-12`, on12th[index] ?? 0, { description: "MERCADO BOM" }),
    ]);
    const deps = statusDeps([OPENING, ...history], { conns: [{ id: "conn-1", synced: "2026-12-12T12:00:00.000Z" }] });
    saveGroup(deps, "Mercado", { any: [{ text: "mercado" }] });
    const group = groupNamed(await status(deps), "Mercado");
    const projection = projectionOf(group);
    assert.equal(projection["cutoff"], "2026-12-11");
    assert.deepEqual(projection.usualVariableRest, { median: "20.00", min: "19.00", max: "21.00" });
    assert.deepEqual(group["dataThrough"], [{ connectionId: "conn-1", through: "2026-12-11" }]);
  });

  it("marks the projection incomplete when a stale bank holds rows of the group in the window, and leaves them out of the rest", async () => {
    const conns = [{ id: "conn-1", synced: YESTERDAY_SYNC }, { id: "conn-2", synced: "2026-09-01T12:00:00.000Z" }];
    const deps = statusDeps([...EARLY_EACH_MONTH, row("stale-oct", "2026-10-25", -9_000, { description: "PADARIA DO BAIRRO", conn: "conn-2" })], { conns });
    saveGroup(deps, "Padaria", BAKERY, 30_000);
    const group = groupNamed(await status(deps), "Padaria");
    const projection = projectionOf(group);
    assert.equal(projection.available, true);
    assert.equal(projection["incomplete"], true);
    assert.deepEqual(projection["staleConnections"], [{ connectionId: "conn-2", lastUpdatedAt: "2026-09-01T12:00:00.000Z", reason: "no sync for 105 days (stale after 7)" }]);
    assert.deepEqual(projection.usualVariableRest, { median: "0.00", min: "0.00", max: "0.00" });
    assert.equal((group["staleConnections"] as readonly Record<string, unknown>[])[0]?.["connectionId"], "conn-2");
  });

  it("does not mark the projection for a stale bank whose rows of the group are all older than the window", async () => {
    const conns = [{ id: "conn-1", synced: YESTERDAY_SYNC }, { id: "conn-2", synced: "2026-09-01T12:00:00.000Z" }];
    const deps = statusDeps([...EARLY_EACH_MONTH, row("stale-mar", "2026-03-10", -9_000, { description: "PADARIA DO BAIRRO", conn: "conn-2" })], { conns });
    saveGroup(deps, "Padaria", BAKERY, 30_000);
    const group = groupNamed(await status(deps), "Padaria");
    assert.ok(!("incomplete" in projectionOf(group)));
    assert.ok(!("staleConnections" in projectionOf(group)));
    assert.equal((group["staleConnections"] as readonly Record<string, unknown>[])[0]?.["connectionId"], "conn-2");
  });

  it("is unavailable with fewer than three fully covered months, and still says what is committed", async () => {
    const deps = statusDeps([
      row("first", "2026-10-01", -1_000, { description: "PADARIA" }),
      row("nov", "2026-11-03", -1_000, { description: "PADARIA" }),
      row("dec", "2026-12-03", -2_500, { description: "PADARIA" }),
    ]);
    saveGroup(deps, "Padaria", BAKERY);
    const projection = projectionOf(groupNamed(await status(deps), "Padaria"));
    assert.deepEqual(projection, {
      available: false,
      reason: "only 2 fully covered months before 2026-12 (needs 3)",
      scheduledUpcoming: { total: "0.00", items: [] },
      committed: "25.00",
    });
  });

  it("takes the median of the usual rest, with the smallest and the largest", async () => {
    const rests = [["2026-08", -1_000], ["2026-09", -2_000], ["2026-10", -3_100], ["2026-11", -4_000]] as const;
    const deps = statusDeps([
      row("opening-aug", "2026-08-01", 500_000, { description: "SALARIO", fields: { categoryId: "01000000" } }),
      ...rests.map(([month, cents]) => row(`rest-${month}`, `${month}-20`, cents, { description: `FEIRA ${month}` })),
    ]);
    saveGroup(deps, "Feira", { any: [{ text: "feira" }] });
    const projection = projectionOf(groupNamed(await status(deps), "Feira"));
    assert.equal(projection["monthsUsed"], 4);
    assert.deepEqual(projection.usualVariableRest, { median: "25.50", min: "10.00", max: "40.00" });
    assert.equal(projection["committed"], "0.00");
    assert.equal(projection["expected"], "25.50");
    assert.equal(projection["min"], "10.00");
    assert.equal(projection["max"], "40.00");
  });
});

describe("the getSpendingGroupsStatus description", () => {
  it("says how groups count, what the limit reads, and what the projection fields mean", () => {
    for (const phrase of [
      /purchase date, never by bill/u,
      /`getBillSummary` for bills/u,
      /money set aside is shown as `saved`/u,
      /never from a pace/u,
      /`problem` has no numbers and needs `updateSpendingGroup`/u,
      /`committed`/u,
      /`late: true`/u,
      /`usualVariableRest`/u,
      /`incomplete: true`/u,
      /You decide whether anything is worth telling the user/u,
    ]) {
      assert.match(GET_SPENDING_GROUPS_STATUS_DESCRIPTION, phrase);
    }
  });
});
