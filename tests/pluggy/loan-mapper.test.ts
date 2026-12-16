import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ResponseShapeError } from "../../src/pluggy/errors.ts";
import { toLoan } from "../../src/pluggy/loan-mapper.ts";
import { LOAN } from "../../src/pluggy/loan-wire.ts";
import { connection } from "../fakes/fake-bank.ts";
import { ACTIVE_LOAN, loanRow } from "../fakes/pluggy-loans.ts";

describe("toLoan", () => {
  it("rejects a contract whose due date is not a date", () => {
    const row = LOAN.parse(loanRow(ACTIVE_LOAN, { dueDate: "not a date" }));

    assert.throws(() => toLoan(row, connection("conn-1")), (error: unknown) => {
      assert.ok(error instanceof ResponseShapeError);
      assert.match(error.message, /invalid loan due date: not a date/u);
      return true;
    });
  });

  it("reports the contract due date as the UTC day of the wire timestamp, like bill dates", () => {
    const row = LOAN.parse(loanRow(ACTIVE_LOAN, { dueDate: "2027-04-10T23:30:00.000-03:00" }));

    assert.equal(toLoan(row, connection("conn-1")).contractDueDate, "2027-04-11");
  });

  for (const kind of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
    it(`rejects ${JSON.stringify(kind)} as an unrecognised loan kind`, () => {
      const row = LOAN.parse(loanRow(ACTIVE_LOAN, { kind }));

      assert.throws(() => toLoan(row, connection("conn-1")), (error: unknown) => {
        assert.ok(error instanceof ResponseShapeError);
        assert.ok(error.message.includes(`unrecognised loan kind: ${kind}`), error.message);
        return true;
      });
    });
  }

  it("rejects an inherited property name as a loan kind even when the product type says overdraft", () => {
    const row = LOAN.parse(loanRow(ACTIVE_LOAN, { type: "CHEQUE_ESPECIAL", kind: "constructor" }));

    assert.throws(() => toLoan(row, connection("conn-1")), (error: unknown) => {
      assert.ok(error instanceof ResponseShapeError);
      assert.ok(error.message.includes("unrecognised loan kind: constructor"), error.message);
      return true;
    });
  });
});
