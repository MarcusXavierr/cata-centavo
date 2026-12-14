import assert from "node:assert/strict";
import { test } from "node:test";

import { INVESTMENT_TRANSACTION, INVESTMENT_TRANSACTION_PAGE } from "../../src/pluggy/investment-transaction-wire.ts";
import {
  HELD_CDB_BUY,
  HELD_CDB_SELL,
  HELD_FUND_BUY,
  historyPage,
  WITHDRAWN_CDB_BUY,
  WITHDRAWN_CDB_SELL,
} from "../fakes/pluggy-investments.ts";

test("every fixture movement parses inside a page envelope", () => {
  const rows = [HELD_CDB_BUY, HELD_CDB_SELL, WITHDRAWN_CDB_BUY, WITHDRAWN_CDB_SELL, HELD_FUND_BUY];

  const page = INVESTMENT_TRANSACTION_PAGE.parse(historyPage(rows));

  assert.deepEqual(page.results.map(({ id }) => id), rows.map(({ id }) => id));
});

for (const key of ["id", "date", "amount"]) {
  test(`a movement without ${key} fails`, () => {
    const row: Record<string, unknown> = { ...HELD_CDB_SELL };
    delete row[key];

    assert.equal(INVESTMENT_TRANSACTION.safeParse(row).success, false);
  });
}
