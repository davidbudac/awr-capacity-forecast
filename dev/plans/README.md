# Implementation Plans

Historical work orders. An automated audit wrote them on 2026-11-10
against commit `d91e3f8` (correctness, security, performance, tests, tech
debt, dependencies, DX, docs, direction). Rows 001, 003, 005 and 009 were
brought up to date on 2026-12-16; 004 and 008 were not re-checked. The code
and `CHANGELOG.md` are the current state.

Not to be confused with `dev/PLAN.md`, the project's milestone history.

## Execution order & status

| Plan | Title | Priority | Effort | Depends on | Status |
|------|-------|----------|--------|------------|--------|
| [001](001-small-correctness-fixes.md) | Nine small fixes: ORDS label escaping, zero knobs, installer gates, ordering | P1 | S | — | DONE (merged to main in 657c5cf) |
| [002](002-lab-credentials-out-of-tracked-files.md) | No login literal in a tracked file (public repo); operator rotates | P1 | S | — | DONE (2026-11-12; branch `t3/awr-capacity-predictions`, one commit; offline checks pass, no database run needed; also edited `grafana/README.md`, `docs/usage.html`, `CLAUDE.md`; the APEX row and `bench/env.sh.example` held placeholders already; operator rotation of the Grafana and docker-elk logins still open, and `grafana/.env` needs `GF_ADMIN_PASSWORD` before the next compose command; `test/lint_secrets.sh`, run by `test/check.sh`, now keeps a login literal out of tracked files, `plans/` aside) |
| [003](003-esm-top-n-per-database.md) | ESM trains the top N of each database and retires unselected models | P2 | M | — | DONE (merged to main, d501dda) |
| [004](004-report-windows-per-database.md) | HTML report and briefing anchor windows and dates per database | P2 | M | — | TODO |
| [005](005-passwords-out-of-sql-text-and-argv.md) | Generated reader password stays in its bind; no password on argv | P2 | M | — | DONE (release fixes 2026-12: the self path keeps the password in a bind; the wrappers send CONNECT on stdin) |
| [006](006-memory-views-skip-old-startups.md) | Memory views skip startups that ended before the window (exact) | P2 | S-M | — | DONE (unit U02, 2026-11-13; harness CAPW1 1907 passed, 0 failed; every memory view identical before and after on the fixture and the demo fixture; demo fixture, shared VM: `test/mem_timing.sql` 279 / 329 s before, 118 / 99 s after; documentation updated too) |
| [007](007-advisor-gain-over-whole-interval-dbtime.md) | Advisor gain divided by the DB time of its whole interval | P2 | S-M | 006 | DONE (unit U08, 2026-11-13; harness CAPW1 2099 passed, 0 failed, with the unit's other change, `CAPM_VERDICT` reading `CAPM_AREA` once; the gap assertions are closed forms, and a probe on the old join read 0.4573 percent where they expect 0.4500; a second assertion pins the window-edge fallback; demo fixture, shared VM, plan 006 against 007: `capm_advice` 1.5 s and 1.5 s, `capm_area` 4.5 s and 3.1 s, `capm_verdict` 16.6 s and 15.0 s; every memory view identical on both fixtures; step 1's count on real AWR not taken, CAPX2 was off limits) |
| [008](008-refresh-parse-cost.md) | Slim `CAPR_COVERAGE`; measured decision on a no-CBQT hint in refresh | P2 | S + M | — | TODO |
| [009](009-repository-purge-test.md) | Automated test and lever for `cap_repo.purge` | P3 | M | — | DONE, adapted (release fixes 2026-12: `test/repo_purge_test.sql`, `test/dbmint_repo_test.sh`) |

Status values: TODO | IN PROGRESS | DONE | BLOCKED (with one-line reason) | REJECTED (with one-line rationale — finding fixed independently or approach abandoned)

Operator markers an executor looks for in the Status cell:

- 008: `Part B: apply approved` — permission to add the optimizer hint after
  the measurement was reported. Without it, plan 008 stops after its report.

## Dependency notes

- 007 requires 006 only because both edit `ddl/42_memory_views.sql` and 007's
  timing gate uses `test/mem_timing.sql`, which 006 creates.
- 001, 003, 006, 007 and 008 each edit `test/run_test.sql` or
  `test/run_test_ml.sql` by **adding** assertions in different places; run
  them one at a time on the shared tree (one writer per worktree), each with
  its own harness schema.
- Every plan with a database gate needs the maintainer's VM (`dbmint`) and a
  throwaway PDB1 schema assigned by the operator. 005's database check and
  009's schema choice are explicitly the operator's.

## What the database gates cost

One `test/dbmint_harness.sh` run is about 110 minutes and up to 4.3 GB of PGA
in one session (27.1). Plans 001, 003, 004, 008A need one run each; 006 and 007 two
each. Do not run two harnesses on one schema, and never two at once on the
VM: two `run_test.sql` sessions do not fit under its 5 GB PGA limit.

## Findings considered and rejected

So nobody re-audits them:

- **Memory verdicts of a database whose AWR stopped stay "actionable"**
  (proposed: add `is_current` to `CAPR_MEM_VERDICT`). Rejected on reading the
  code: the forecasts behave the same way. `is_current` in the `CAPF_` views
  is relative to the database's *own* newest day (`ddl/30_forecast_views.sql:44-46`),
  so a stopped database's fits stay current too; `DATA_STALE` is the one
  place that compares with `SYSDATE`. Hiding a retired target from reports
  would be a suite-wide design change, not a memory-view fix.
- **START restart in the standalone query waits for 14 days of data**: a
  documented trade-off (`standalone/README.md`, "Only when at least 14 days
  are left").
- **Live ceiling joined by tablespace name; PDB$SEED rows in the suite's
  tablespace usage; advisor "current size" taken from the instance's latest
  snapshot**: each depends on Oracle behaviour nobody verified (rows kept
  after a drop and re-create, seed rows in `DBA_HIST_TBSPC_SPACE_USAGE`, an
  advisor skipping one snapshot). Investigate on a real database before
  planning anything.
- **Splitting `test/run_test.sql`, `ddl/42`, `ddl/45`, `report_brief.sql`**:
  each is one layer in load order; more files cost more than they give under
  SQL*Plus `@@` path rules. Splitting `run_test.sql` is worth it only after
  measuring where its 30 minutes go.
- **`elk/export.sh` argument validation, the ESM model swap window (drop then
  rename), `:latest` lab images, orphan pages under `docs/diagrams/` and
  `docs/mockups/`, hard-coded `dbmint` in the test levers, splitting
  `CLAUDE.md`**: real but low value or the maintainer's call; not planned.

## Audited, found, not selected for a plan this round

The maintainer chose not to plan these yet; they remain open findings.

- **A purge spread over two days counts as two cliffs = CYCLIC**. Closed
  (2026-11-12): cliff days at most `cliff_merge_days` (1) apart are one purge
  event, in `ddl/30_forecast_views.sql` and both standalone queries
  (`FIX_PURGE2`, standalone `PURGE2` / `PURGE3`).
- **`test/run_test.sql` assumes the fixture was loaded today**
  (`--no-fixture` the next morning fails at `:4621`). The other half of this
  finding is closed (2026-11-12): `test/check.sh` is the one entry point for
  the offline checks, `test/dbmint_harness.sh` and
  `.github/workflows/check.yml` run it, and it includes `test/docs_lint.sh`.
  The lints now read tracked files only, so a file under `reports/` no
  longer fails them.
- **The ORDS module reads live views per request.** The other half of this
  finding is closed (2026-11-13, improve program unit U15): the module is
  protected by the ORDS privilege `awrcap.read` (OAuth2 client credentials,
  `grafana/ords/awrcap_client.sql`), `install.sh` `ORDS=Y` publishes it
  protected, and `PUBLIC` is an explicit argument of a hand run. The memory
  handlers (`mem_verdicts`, `mem_evidence`) are the slowest live reads.
- **`cap_results.purge` is never scheduled; the alert spool file is written
  in place; a re-install does not quiesce running jobs.**
- **HTML page robustness**: unguarded `JSON.parse`, hour 24 not drawn, hover
  on an empty card throws (`report/html/report.js:4,633,1176`).

## Findings closed outside a plan

- **Standalone query has no automated test**: closed 2026-11-12 (improve
  program unit U01). `test/standalone_test.sh <SCHEMA>` feeds the unchanged
  `standalone/tbspc_capacity.sql` and `tbspc_monitor.sql` with designed
  series through views named like their sources.
- **STOP cannot fire with one or two growth days in the window**: closed
  2026-11-12 (U01). STOP's chance term is `(span / (span + pause)) ^ g`
  instead of `^ (g - 1)`, in both files. The lever was red on exactly these
  cases before the change. START keeps `g - 1`.

- **Nothing read `CAPR_FORECAST_ACCURACY`; the stored fits had no band**:
  closed 2026-11-13 (improve program unit U11). `CAP_FIT_HIST` keeps each
  fit's +30 projection and band, `CAPR_FIT_TRACK` grades every series'
  earlier forecasts (error, bias, band hits, band factor, reliability), and
  the four report drivers print it. `PLAN.md` M28 lists what it does not do.
- **`report/notify.sh` delivered the events of acknowledged alerts**: closed
  2026-11-13 (U11). `CAPR_ALERT_EVENTS.acked`, skipped by default,
  `--include-acked` sends them.

## Units outside the numbered plans

- **U14, doctor alert volume** (improve program 2026-11): `CAPR_ANOM_VOLUME`
  and `CAPR_ALERT_VOLUME`, the knobs `noise_episodes` / `noise_flag_pct`,
  `doctor.sql` section 12 and a closing line in the text report's section 0.
  U22 added `noise_min_days` (the share rule needs 7 scored days) and the
  noisy count as one line in the briefing and the HTML report's alert list.
- **U22, defect sweep** (2026-11-13): anomaly messages and alert units of
  the I/O series follow the series' unit (they read GiB/day and `GIB`); a
  positional `top_n` passed alone was ignored (ORA-00932 in the drivers'
  argument SELECT, `test/lint_nullif_args.sh`); `test/report_html_test.js`
  failed on a fixture page (its family list lacked the I/O sections and its
  built I/O series counted days from the row count).

## Direction options (not planned; the maintainer said "none for now")

- Port the standalone STOP / START window restart into the suite's
  tablespace forecast. Done (2026-11-12), on by default (`quiet_days` 14, 0 =
  off): `restart_reason` / `restart_day` on `CAPF_TBSPC_FORECAST` and
  `CAPR_FIT`. The dashboards show them since U20 (below).
- Tablespace families (one tablespace per month, quarter or year judged as a
  group). Done (2026-11-13, improve program unit U10, PLAN.md M9.7):
  `ddl/32_tbspc_family.sql`, operator table `CAP_TBSPC_FAMILY`, alert kind
  `TBSPC_FAMILY`. Open: `TBSPC_FULL` still fires for a filling member whose
  family says it fits; no mirror in the standalone queries.
- Port the standalone shared-disk forecast (`dtf_shared`, `disk_dtf`) into
  the suite. Done (2026-11-13): `ddl/33_shared_disk.sql`, the live source
  `CAPV_TBSPC_LIVE`, the operator table `CAP_DISK_OVERRIDE` and the
  `DISK_FULL` alert (PLAN.md M29). One disk per database: datafiles are not
  mapped to devices or disk groups.
- `target_name` and the memory verdicts in the dashboards. Done 2026-11-13:
  the ELK and ORDS / Grafana paths carry both (U15), with the `IOPS` /
  `IO_MBPS` series. APEX (U17): target filter and column, a Targets page
  (`CAPR_TARGETS`), a Memory sizing page (`CAPR_MEM_*`) and the `IOPS` /
  `IO_MBPS` charts. Every APEX query runs on the fixture without APEX
  (`apex/test/apex_probe.sql`); the import into APEX and the rendered pages
  are unverified, because the lab has no APEX instance.
- The second dashboard pass. Done 2026-11-13 (improve program unit U20):
  the ELK export, the ORDS module with its Grafana boards and the APEX app
  show the restart reason and day, the forecast track record
  (`CAPR_FIT_TRACK`), the shared disk (`CAPR_DISK`, `CAPR_TBSPC_SHARED`),
  the tablespace families and the alert volume (`CAPR_ALERT_VOLUME`; not in
  APEX). The ORDS memory handlers read the snapshot tables. The demo story
  (`test/demo_fixture.sql`) gained I/O statistics, the monthly family
  `TAX_DOCS_#` and live ceilings on a disk with 180 GiB free, so
  `TBSPC_FAMILY`, `DISK_FULL`, STOP restarts and the I/O panels show data;
  `docs/demo/` is regenerated from it. The demo has no run history, so every
  track record there reads UNKNOWN. APEX stays unverified in APEX itself.
- A persisted memory verdict history (`CAPR_MEM_VERDICT_S` is already filled
  on every refresh; `CAP_FIT_HIST` is the pattern).

## Not audited

`doctor.sql` and `target/check.sql` line by line; the generated pull
statements in `ddl/13_seam_repository.sql`; the generated APEX export (since
checked by `apex/test/export_check.py` and `apex/test/apex_probe.sql`); the
ELK / Grafana dashboard builders' internals; `docs/*.html` beyond spot
checks; any runtime behaviour (no database was connected during the audit).
The nine offline checks all passed at `d91e3f8`.
