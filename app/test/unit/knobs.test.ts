import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KNOB_GROUPS } from "../../web/lib/knobs.ts";
import { SUITE } from "../support/server.ts";

test("the configuration page knows every knob of the suite, and no other", () => {
  const ddl = readFileSync(join(SUITE, "ddl", "05_config.sql"), "utf8");
  const view = ddl.slice(ddl.search(/CREATE OR REPLACE VIEW cap_cfg AS/i));
  const cfg = new Set([...view.slice(0, view.indexOf(";")).matchAll(/'([a-z][a-z0-9_]+)'/g)].map((m) => m[1]!));
  cfg.delete("suite_version");
  const shown = KNOB_GROUPS.flatMap((g) => Object.keys(g.knobs));
  assert.equal(new Set(shown).size, shown.length, "a knob is listed once");
  assert.ok(cfg.size > 90, `found ${cfg.size} knobs in CAP_CFG`);
  assert.deepEqual([...cfg].filter((k) => !shown.includes(k)), [], "missing from web/lib/knobs.ts");
  assert.deepEqual(shown.filter((k) => !cfg.has(k)), [], "gone from CAP_CFG");
});
