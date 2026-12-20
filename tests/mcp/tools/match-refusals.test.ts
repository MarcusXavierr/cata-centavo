import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import type { TransactionFilter } from "../../../src/core/contracts.ts";
import type { TransactionReader } from "../../../src/core/transactions.ts";
import { handleCompareSpending } from "../../../src/mcp/tools/compare-spending.ts";
import type { ToolDeps } from "../../../src/mcp/tools/result.ts";
import { handlePreviewSpendingGroup } from "../../../src/mcp/tools/preview-spending-group.ts";
import { handleListTransactions, handleSummarizeTransactions } from "../../../src/mcp/tools/transactions.ts";
import { account, connection } from "../../fakes/fake-bank.ts";
import { fakeLogger } from "../../fakes/fake-logger.ts";
import { fakeSource } from "../../fakes/fake-source.ts";

type Recording = ToolDeps & { readonly filters: readonly TransactionFilter[]; readonly loads: () => number };

/** A reader that answers with nothing and records every query, so a refusal can be proven to come before any read. */
function recordingDeps(): Recording {
  const filters: TransactionFilter[] = [];
  let loads = 0;
  const reader: TransactionReader = {
    load: async () => {
      loads += 1;
      return { accounts: [account("acc-1")], unavailable: [] };
    },
    query: (filter) => {
      filters.push(filter);
      return [];
    },
    byIds: () => [],
    flagMatch: (filter) => {
      filters.push(filter);
      return [];
    },
    cardRows: () => [],
    dataThrough: () => new Map(),
    cardsSeen: () => [],
    bills: () => null,
    billPayments: () => [],
  };
  const source = fakeSource({ connections: [connection("conn-1")], accounts: { "conn-1": [account("acc-1")] } });
  const namedCards = source.namedCards ?? null;
  return { source, reader, writer: source.writer, namedCards, clock: { now: () => new Date("2026-12-20T15:00:00.000Z") }, log: fakeLogger(), filters, loads: () => loads };
}

const MONTH = { startDate: "2026-11-01", endDate: "2026-11-30" };

type Tool = { readonly name: string; readonly call: (deps: ToolDeps, match: unknown) => Promise<CallToolResult> };

const TOOLS: readonly Tool[] = [
  { name: "summarizeTransactions", call: (deps, match) => handleSummarizeTransactions(deps, { ...MONTH, match }) },
  { name: "listTransactions", call: (deps, match) => handleListTransactions(deps, { ...MONTH, limit: 10, match }) },
  { name: "compareSpending", call: (deps, match) => handleCompareSpending(deps, { periodA: MONTH, periodB: MONTH, match }) },
  { name: "previewSpendingGroup", call: (deps, match) => handlePreviewSpendingGroup(deps, { match }) },
];

function textOf(result: CallToolResult): string {
  const first = result.content[0];
  assert.ok(first !== undefined && first.type === "text");
  return first.text;
}

const HANG = "which is refused because it can make a search hang";

const REFUSALS: readonly { readonly name: string; readonly match: unknown; readonly expected: string }[] = [
  { name: "a regex that does not compile", match: { any: [{ category: "11020000" }, { regex: "(" }] }, expected: "match.any.1.regex does not compile: Invalid regular expression: /(/iu: Unterminated group." },
  { name: "a nested quantifier", match: { any: [{ regex: "(a+)+$" }] }, expected: `match.any.0.regex uses a nested quantifier such as (a+)+, ${HANG}.` },
  { name: "a backreference", match: { any: [{ regex: "(a)\\1" }] }, expected: `match.any.0.regex uses a backreference, ${HANG}.` },
  { name: "a lookahead", match: { any: [{ regex: "(?=x)" }] }, expected: `match.any.0.regex uses a lookaround, ${HANG}.` },
  { name: "a lookbehind", match: { any: [{ regex: "(?<!x)" }] }, expected: `match.any.0.regex uses a lookaround, ${HANG}.` },
  { name: "a 201-character regex", match: { any: [{ regex: "a".repeat(201) }] }, expected: "match.any.0.regex is longer than 200 characters." },
  { name: "an unknown category", match: { any: [{ category: "12345678" }] }, expected: 'match.any.0.category must be a category id from the tree, or "none" for uncategorized.' },
  { name: "a short document in an exclude", match: { any: [{ text: "x" }], exclude: [{ document: "123" }] }, expected: "match.exclude.0.document must be a CPF (11 digits) or a CNPJ (14 digits)." },
  { name: "a seven-digit CNPJ root", match: { any: [{ cnpjRoot: "1234567" }] }, expected: "match.any.0.cnpjRoot must be the first 8 digits of a CNPJ." },
  { name: "a five-digit MCC", match: { any: [{ mcc: "12345" }] }, expected: "match.any.0.mcc must be 1 to 4 digits." },
  { name: "text that normalizes to nothing", match: { any: [{ text: "LTDA" }] }, expected: "match.any.0.text must contain a word once accents, case and legal suffixes like LTDA are set aside." },
  { name: "an empty amount", match: { any: [{ amount: {} }] }, expected: "match.any.0.amount must have minAmountCents, maxAmountCents or both." },
  { name: "an inverted amount", match: { any: [{ amount: { minAmountCents: 10, maxAmountCents: 5 } }] }, expected: "match.any.0.amount must not have minAmountCents above maxAmountCents." },
  { name: "a five-digit card number", match: { any: [{ cardLastFour: "12345" }] }, expected: 'match.any.0.cardLastFour must be the last 4 digits of a card, or "none" for rows without a card number.' },
  { name: "a card number with a letter", match: { any: [{ cardLastFour: "12a4" }] }, expected: 'match.any.0.cardLastFour must be the last 4 digits of a card, or "none" for rows without a card number.' },
  { name: "a malformed card id", match: { any: [{ cardId: "grp_0123456789ab" }] }, expected: "match.any.0.cardId must be a card id like card_0123456789ab, as listCards shows it." },
  { name: "an empty rule", match: { any: [{}] }, expected: "match.any.0 must have at least one condition." },
  { name: "an unknown condition", match: { any: [{ regexp: "x" }] }, expected: 'match.any.0 Unrecognized key: "regexp".' },
  { name: "no rules", match: { any: [] }, expected: "match.any Too small: expected array to have >=1 items." },
  { name: "21 rules", match: { any: Array.from({ length: 21 }, () => ({ text: "x" })) }, expected: "match.any Too big: expected array to have <=20 items." },
];

for (const tool of TOOLS) {
  describe(`${tool.name} refuses an invalid match before any query`, () => {
    for (const { name, match, expected } of REFUSALS) {
      it(`refuses ${name}, naming the condition`, async () => {
        const deps = recordingDeps();
        const result = await tool.call(deps, match);
        assert.equal(result.isError, true);
        assert.equal(textOf(result), `Invalid transaction filters: ${expected}`);
        assert.deepEqual(deps.filters, []);
        assert.equal(deps.loads(), 0);
      });
    }

    it("accepts a 200-character safe regex", async () => {
      const deps = recordingDeps();
      const result = await tool.call(deps, { any: [{ regex: "a".repeat(200) }] });
      assert.notEqual(result.isError, true, textOf(result));
      assert.ok(deps.filters.length > 0);
    });

    it("refuses an account that is not connected, after loading and before any query", async () => {
      const deps = recordingDeps();
      const result = await tool.call(deps, { any: [{ regex: "ifood" }], exclude: [{ text: "x" }, { accountId: "acc-unknown" }] });
      assert.equal(result.isError, true);
      assert.equal(textOf(result), "Invalid transaction filters: match.exclude.1.accountId is not one of the connected accounts.");
      assert.equal(deps.loads(), 1);
      assert.deepEqual(deps.filters, []);
    });

    for (const { kind, value } of [{ kind: "card", value: "Cartão da Ana" }, { kind: "cardId", value: "card_0123456789ab" }]) {
      it(`refuses a ${kind} no saved card has, after loading and before any query`, async () => {
        const deps = recordingDeps();
        const result = await tool.call(deps, { any: [{ regex: "ifood" }, { [kind]: value }] });
        assert.equal(result.isError, true);
        assert.equal(textOf(result), `Invalid transaction filters: match.any.1.${kind} is not a named card; listCards shows them.`);
        assert.equal(deps.loads(), 1);
        assert.deepEqual(deps.filters, []);
      });
    }

    it("passes a saved card, by name and by id, through to the query", async () => {
      const deps = recordingDeps();
      const saved = deps.namedCards?.insert({ name: "Cartão da Ana", nameKey: "cartao da ana", type: "adicional", members: [{ accountId: "acc-1", lastFour: "2222" }] });
      assert.ok(saved !== undefined);
      const result = await tool.call(deps, { any: [{ card: "CARTÃO DA ANA" }, { cardId: saved.id }] });
      assert.notEqual(result.isError, true, textOf(result));
      assert.deepEqual(deps.filters[0]?.match, { any: [{ card: "cartao da ana" }, { cardId: saved.id }] });
    });

    it("passes a known account through to the query", async () => {
      const deps = recordingDeps();
      const result = await tool.call(deps, { any: [{ accountId: "acc-1" }] });
      assert.notEqual(result.isError, true, textOf(result));
      assert.deepEqual(deps.filters[0]?.match, { any: [{ accountId: "acc-1" }] });
    });

    it("hands the query the normalized match", async () => {
      const deps = recordingDeps();
      await tool.call(deps, { any: [{ mcc: "0742", paymentMethod: "pix" }], exclude: [{ document: "12.345.678/0001-90" }] });
      assert.deepEqual(deps.filters[0]?.match, { any: [{ paymentMethod: "PIX", mcc: "742" }], exclude: [{ document: "12345678000190" }] });
    });
  });
}
