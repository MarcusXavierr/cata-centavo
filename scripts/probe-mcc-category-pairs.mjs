#!/usr/bin/env node
/**
 * Counts (MCC, Pluggy category id) pairs over every credit card transaction the
 * configured Pluggy items can see, and prints nothing else.
 *
 * It is the evidence behind the MCC table's subcategories (ADR-0012,
 * docs/research/2026-12-15-mcc-subcategory-probe.md). Read-only, and by
 * construction it keeps no amount, date, description, document, name or id in
 * memory: each row is reduced to its `payeeMCC` and its `categoryId` the moment
 * it arrives.
 *
 *   PLUGGY_CLIENT_ID=… PLUGGY_CLIENT_SECRET=… PLUGGY_ITEM_IDS=a,b,c \
 *     node scripts/probe-mcc-category-pairs.mjs > docs/research/2026-12-15-mcc-category-pairs.json
 *
 * Output: `{ "<mcc>": { "<categoryId>": count } }` on stdout, keys sorted; one
 * line with the total on stderr. No repository imports, so it does not rot with
 * `src/`.
 */

const BASE = "https://api.pluggy.ai";
const MAX_HOPS = 500;

function env(name) {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(`${name} is missing`);
  }
  return value.trim();
}

async function request(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, init);
  if (!response.ok) {
    // The status alone: an error body can echo request details.
    throw new Error(`${init.method ?? "GET"} ${path.split("?")[0]} answered ${response.status}`);
  }
  return response.json();
}

async function authenticate() {
  const body = JSON.stringify({ clientId: env("PLUGGY_CLIENT_ID"), clientSecret: env("PLUGGY_CLIENT_SECRET") });
  const { apiKey } = await request("/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  return { "X-API-KEY": apiKey };
}

async function creditAccountIds(headers, itemId) {
  const page = await request(`/accounts?itemId=${encodeURIComponent(itemId)}&pageSize=500&page=1`, { headers });
  return page.results.filter((account) => account.type === "CREDIT").map((account) => account.id);
}

function count(pairs, row) {
  const mcc = row.creditCardMetadata?.payeeMCC;
  const categoryId = row.categoryId;
  if (mcc === undefined || mcc === null || categoryId === undefined || categoryId === null) {
    return 0;
  }
  const key = String(mcc);
  const byCategory = pairs.get(key) ?? new Map();
  byCategory.set(categoryId, (byCategory.get(categoryId) ?? 0) + 1);
  pairs.set(key, byCategory);
  return 1;
}

async function walkAccount(headers, accountId, pairs) {
  let path = `/v2/transactions?accountId=${encodeURIComponent(accountId)}`;
  const seen = new Set();
  let counted = 0;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const page = await request(path, { headers });
    for (const row of page.results) {
      counted += count(pairs, row);
    }
    if (page.next === null || page.next === undefined || seen.has(page.next)) {
      return counted;
    }
    seen.add(page.next);
    path = `/v2/transactions${page.next}`;
  }
  return counted;
}

function sorted(pairs) {
  const out = {};
  for (const mcc of [...pairs.keys()].sort((a, b) => Number(a) - Number(b))) {
    const byCategory = pairs.get(mcc);
    out[mcc] = Object.fromEntries([...byCategory.keys()].sort().map((id) => [id, byCategory.get(id)]));
  }
  return out;
}

async function main() {
  const headers = await authenticate();
  const pairs = new Map();
  let total = 0;
  for (const itemId of env("PLUGGY_ITEM_IDS").split(",").map((id) => id.trim()).filter(Boolean)) {
    for (const accountId of await creditAccountIds(headers, itemId)) {
      total += await walkAccount(headers, accountId, pairs);
    }
  }
  process.stdout.write(`${JSON.stringify(sorted(pairs), null, 2)}\n`);
  process.stderr.write(`${total} card transactions with both an MCC and a category, ${pairs.size} codes\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
