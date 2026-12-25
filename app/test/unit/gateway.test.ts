import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError } from "../../server/errors.ts";
import { OracleGateway } from "../../server/oracle/gateway.ts";
import type { Store } from "../../server/store/store.ts";

const db = new OracleGateway({} as Store);
const cases: [string, string, string?][] = [
  ["ORA-12541: TNS:no listener", "unreachable"],
  ["ORA-12170: TNS:Connect timeout occurred", "unreachable"],
  ["NJS-503: connection to host db-prod-01.example.com port 1521 could not be established", "unreachable"],
  ["ORA-12725: unmatched parentheses in regular expression", "oracle_error"],
  ["ORA-01017: invalid username/password; logon denied", "login_failed"],
  ["ORA-20071: no target NOPE (see CAP_TARGET)\nORA-06512: at \"AWRCAP.CAP_REPO\", line 12", "suite_error", "no target NOPE (see CAP_TARGET)"],
  ["ORA-27486: insufficient privileges", "oracle_error"],
  ["ORA-00942: table or view does not exist\nHelp: https://docs.oracle.com/error-help/db/ora-00942/", "oracle_error", "ORA-00942: table or view does not exist"],
];

test("a database error becomes one a person can act on", () => {
  for (const [message, code, text] of cases) {
    const e = db.explain(new Error(message));
    assert.ok(e instanceof AppError);
    assert.deepEqual([e.code, e.message], [code, text ?? message]);
  }
});
