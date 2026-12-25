# AWR Capacity Forecast

[![check](https://github.com/davidbudac/awr-capacity-forecast/actions/workflows/check.yml/badge.svg)](https://github.com/davidbudac/awr-capacity-forecast/actions/workflows/check.yml)

Capacity forecasts and anomaly detection for Oracle Database 19c,
computed inside the database from AWR history. Views, PL/SQL and SQL\*Plus
reports; no agent, no external ML service. Release 27.1
([changes](CHANGELOG.md)).

> [!IMPORTANT]
> **Licensing.** The suite reads AWR (`DBA_HIST_*`). That needs Oracle
> Database Enterprise Edition with the Oracle Diagnostics Pack licensed on
> every database it measures (`control_management_pack_access` includes
> `DIAGNOSTIC`). The optional Tier 2 uses Oracle Machine Learning, part of
> the database licence since 19c (before, the Advanced Analytics option).
> This project is not an Oracle product and is not affiliated with or
> endorsed by Oracle. Oracle is a registered trademark of Oracle
> Corporation and/or its affiliates. It comes with no warranty: see
> [LICENSE](LICENSE).

**[Sample report](https://davidbudac.github.io/awr-capacity-forecast/demo/cap_report_demo.html)**
· [one-page briefing](https://davidbudac.github.io/awr-capacity-forecast/demo/cap_brief_demo.html)
· [documentation](https://davidbudac.github.io/awr-capacity-forecast/)
· [15-minute tutorial](https://davidbudac.github.io/awr-capacity-forecast/tutorial.html)
· [control center](https://davidbudac.github.io/awr-capacity-forecast/app.html)

The samples are real output from a fictional database with 150 days of test AWR history.

![One tablespace: AWR history with one anomalous day, then a dashed forecast and 95% band that crosses the ceiling 57 to 77 days out](docs/diagrams/readme/forecast.svg)

## What it computes

| Question | Output |
|----------|--------|
| When does a tablespace fill? | Size at +30 / 90 / 180 / 365 days with 95% bands, `days_to_full` with worst/best case, GiB to add and the date to add them by |
| When is the disk behind the datafiles full? | Every tablespace forecast against the one disk they share: `dtf_shared`, the size each reaches, `disk_dtf` and a `DISK_FULL` alert |
| How much CPU headroom is left? | Host busy% (average, p95, peak window) and DB CPU per container, days to saturation, level shifts, hosts already hot |
| One tablespace per month: will this one fit, how big must the next be? | Tablespaces named by period form a family: each member's state and final size, the size the next member needs, and the filling member's expected size against its ceiling |
| Which fixed limits are close? | `processes`, `sessions`, PGA allocated against `pga_aggregate_limit`, redo GiB/day against the FRA, DB size, ASM disk groups, TEMP / UNDO peaks; I/O requests and MB per second as a trend with no limit |
| Is instance memory sized well? | A grade per area (SGA, buffer cache, shared pool, PGA target and limit) from Oracle's advisors and observed symptoms, with the evidence and a suggested size |
| Is today unusual? | Median + MAD flags against three baselines: last 28 days, same weekday, same weekday and hour (CPU) |
| Which forecast to trust? | A holdout backtest scores each engine's MAPE and bias |

Every number can be checked by hand: the anomaly flags show value, median,
threshold and robust z, and the `drill_*` scripts print the fit arithmetic.

## How it works

![Each target's AWR, copied over a database link, or test fixtures feed the CAPV seam; CAPD daily rollups feed CAPF forecasts and CAPA anomalies, which meet in the CAPR report views](docs/diagrams/readme/dataflow.svg)

- Every measured database is a target: a repository copies its `DBA_HIST_*`
  over a DB link, also when the repository measures itself. Only the `CAPV_`
  seam reads the copies (or the test fixtures); everything above is the same
  SQL.
- **Tier 1**: SQL linear fit (least squares, or Theil-Sen / drift on demand),
  anchored at today's value. A tablespace fit restarts after a purge and
  where growth stopped or began, so a tablespace that filled and then
  stopped gets no full date. Tablespaces named by period (`SALES_202601`,
  `SALES_202602`) are also judged as a family. **Tier 2** (optional): OML
  exponential smoothing as a second opinion, at most +30 days on 19c.
- Thresholds live in the `CAP_CONFIG` table, never in the SQL.

The whole system, measured databases on the left and consumers on the right:

![Each measured database keeps its AWR and a read-only reader; the repository pulls AWR over a database link hourly into its own copies, computes everything as views over them, stores results and alert state, and serves reports, dashboards and monitoring](docs/diagrams/readme/architecture.svg)

Details: [How it works](https://davidbudac.github.io/awr-capacity-forecast/concepts.html)
(the mathematics) and
[Architecture](https://davidbudac.github.io/awr-capacity-forecast/architecture.html)
(components and data flows, in diagrams).

## Requirements and caveats

- **Tested on** Oracle Database 19.27, single instance, a CDB with PDBs, on
  Linux, with SQL\*Plus 19c and an American NLS session. **Not tested:**
  RAC, a non-CDB, 21c / 23ai, a non-American NLS session, Windows clients
  (the `.sh` scripts need bash), an upgrade that skips a release. The code
  has branches for a non-CDB and for RAC; neither has run on a real
  database.
- Enterprise Edition and the Diagnostics Pack on each target (above). Each
  target needs a reader with **direct** SELECT grants on the `DBA_HIST_*`
  views and `CDB_TABLESPACE_USAGE_METRICS` (`target/prepare.sql` sets it
  up). The repository owner needs CREATE DATABASE LINK
  (`create_owner.sql`). Tier 2 needs `CREATE MINING MODEL`.
- Forecasts need history: at least 14 days, and the default training window
  is 90.
- PGA: about 1.5 GB per concurrent suite session (refresh, a report driver),
  outside `pga_aggregate_target`. Size `pga_aggregate_limit` for it.
- Read-only against AWR. The suite writes only to its own `CAP_*` tables.

More: [Reference → Caveats](https://davidbudac.github.io/awr-capacity-forecast/reference.html#caveats),
design rationale in [`docs/design.md`](docs/design.md).

## Install

![Path A: the suite lives in a PDB of the measured database and copies its own AWR over a loopback DB link. Path B: each target gets only a read-only reader; a repository copies their AWR hourly over a DB link and runs the suite on the copies](docs/diagrams/readme/deploy.svg)

### One database

On the database host, as SYSDBA in `CDB$ROOT` (a non-CDB is not tested):

```bash
git clone https://github.com/davidbudac/awr-capacity-forecast.git
cd awr-capacity-forecast
./quickstart.sh            # reader + owner + install + collect + first report in reports/
```

It creates the read-only reader `C##AWRRDR` and the schema-only owner
`AWRCAP` in the one open PDB, registers this database as its own target over
a loopback DB link and copies its AWR. It needs SYSDBA and never installs
into SYS. An existing reader keeps its password: when it is not this
owner's, the run stops before any change and names the two ways on
(`CAP_READER_RESET=Y` or another `CAP_READER`).

AWR keeps 8 days by default, so the first report says `INSUFFICIENT_HISTORY`.
The copies keep 400 days and grow with every collect, so schedule the hourly
collect (`CAP_COLLECT_JOB`).

A first report can also list several `*_ANOM` alerts for series that move a
little every day. Run `@doctor.sql` as the owner: section 12 counts the
alerts per kind, names each noisy series and prints the `UPDATE cap_config`
that quiets it (a higher floor knob, or one baseline mode less).

For a lasting install, `./install.sh --profile standalone` (the standalone
install) does the same, trains the Tier 2 models and creates the scheduler
jobs (disabled).
`./install.sh` alone runs a wizard.

To try the suite without reading any AWR, `./install.sh --profile demo`
installs it over a made-up 150-day story into its own owner `AWRCAP_DEMO`
in the one open PDB and writes every report kind.

### A fleet

```bash
# 1. each target (SYSDBA, CDB$ROOT): a read-only reader, nothing else
export CAP_READER_PW='<reader password>'
./install.sh --profile target

# 2. the repository (a 19c database that reaches the targets): owner
#    AWRCAP in the one open PDB (CONTAINER=<pdb> picks another)
./install.sh --profile repository
```

```sql
-- 3. register and copy each target, in the owner's schema
EXEC cap_repo.add_target('CDB1', '//db1.example.com:1521/cdb1', 'C##AWRRDR', '<reader password>')
EXEC cap_repo.collect('CDB1')
-- 4. enable the hourly copy and the nightly job
EXEC DBMS_SCHEDULER.ENABLE('AWRCAP.CAP_COLLECT_JOB')
EXEC DBMS_SCHEDULER.ENABLE('AWRCAP.CAP_NIGHTLY_JOB')
```

### Remove completely

`@uninstall.sql`, as the owner or as SYSDBA under its `CURRENT_SCHEMA`,
drops the jobs, the models, the links and every suite object, and writes
the operator's settings to a replay file first. It drops no user. It ends
by printing what removes the accounts: `DROP USER <owner> CASCADE` and, on
each target, `@target/unprepare.sql` (as SYSDBA in `CDB$ROOT`, with
`DEFINE reader`), which drops the reader.

### No install: the standalone queries

Not to be confused with the standalone install above, which is the whole
suite. `standalone/tbspc_capacity.sql` is the tablespace forecast as one read-only
SELECT over `DBA_HIST_*` and the live `CDB_TABLESPACE_USAGE_METRICS`, run on
the database itself (CDB$ROOT shows every container). It creates nothing and keeps no history:

```
SQL> @standalone/tbspc_capacity.sql
```

One row per permanent tablespace: used, limit, % used, MB/day, R², +30/+90
days, days to full (fitted and worst case), space to add for 90 days, quality
and CRIT / WARN / OK. It is the suite's OLS fit, restarted after a purge or where
growth stopped or began, forecast also against the one disk the tablespaces
share, with the knob defaults in the `prm` CTE. No overrides, CYCLIC peak line, anomalies
or ML.

`standalone/tbspc_monitor.sql` is its monitoring companion: the same forecast,
but it returns only the tablespaces that need an alarm (CRIT or WATCH). It
replaces a plain "critical at 90% used" alarm, which is misleading for a very
large tablespace that is 90% full and months from full. Run it hourly from a
monitoring tool. See [`standalone/tbspc_monitor.md`](standalone/tbspc_monitor.md).

Step by step: [Getting started](https://davidbudac.github.io/awr-capacity-forecast/start.html).
Manual install, modes, privileges: [Reference](https://davidbudac.github.io/awr-capacity-forecast/reference.html#installer).

## Control center

A web app and a desktop app over the repository. The control room shows what
runs, where, and what is due, with the switches and buttons on the picture. The
other pages hold the forecasts, alerts, jobs, models, targets, knobs, every
report, schedules, and delivery to mail, Slack, Teams, PagerDuty, webhooks,
Prometheus and calendars.

![The control room: four databases on a line through collect, training and refresh to reports, alerts and delivery, with a switch or a button at each](docs/assets/app-control-room.png)

```sh
cd app && npm ci && npm run build && npm start     # http://127.0.0.1:7820, Node.js 24
docker compose -f app/compose.yml up -d --build    # or in a container
npm run desktop                                    # or as a desktop app, from app/
```

Open the address, create the administrator, then connect as the suite's owner. An
owner made by `quickstart.sh` has no password yet: give it one first with
`ALTER USER awrcap IDENTIFIED BY "<password>";`. The app needs no Oracle client
and creates nothing in the database.

[Start it, step by step](https://davidbudac.github.io/awr-capacity-forecast/app.html#run),
also as a service, behind TLS, with backup and troubleshooting.
Roles, API, development: [app/README.md](app/README.md).

## Reports and integrations

![Every consumer reads the CAPR_ views: the SQL*Plus reports, ORDS for Grafana, the ELK export and the APEX app](docs/diagrams/readme/consumers.svg)

Run from the repo root (`@@` includes resolve there):

| Command | Output |
|---------|--------|
| `@report/report.sql` | text report, `reports/cap_report_<db>_<ts>.txt` |
| `@report/report_html.sql` | one HTML page, a chart per series ([sample](https://davidbudac.github.io/awr-capacity-forecast/demo/cap_report_demo.html)) |
| `@report/report_brief.sql` | one-page "runway" briefing ([sample](https://davidbudac.github.io/awr-capacity-forecast/demo/cap_brief_demo.html)) |
| `@report/report_csv.sql` | one CSV per report section |
| `@report/drill_tbspc.sql <TBSPC>`, `@report/drill_cpu.sql` | one series with its arithmetic spelled out |
| `@report/drill_mem.sql [DB] [INSTANCE]` | one instance's memory verdicts: evidence, advisor curves, resizes |
| `report/run_report.sh` | cron wrapper: `--html`, `--brief`, `--csv`, `--target NAME`, `--snapshot` |
| `report/notify.sh` | cron: mail and / or webhook for new and escalated alerts, each event once |

Report arguments: `[top_n] [anomaly_days] [show_esm] [dbid] [con_dbid] [LIVE|SNAPSHOT]`;
`-` skips one. `SNAPSHOT` reads the tables of the last `cap_results.refresh`
and takes about a second at any fleet size.

Optional dashboards read the same views: [Kibana](elk/README.md) (a
reference integration from the author's Elastic stack),
[Grafana over ORDS](grafana/README.md) (the ORDS module needs an OAuth2
bearer token), [Oracle APEX](apex/README.md) (experimental: probe-tested,
import unverified since 2026-11)
([screenshots](https://davidbudac.github.io/awr-capacity-forecast/usage.html#kibana)).
For Oracle Enterprise Manager, [oem/](oem/README.md) raises the alerts as
incidents through a metric extension and registers targets from the EM
inventory.

## Alerts

`CAPR_ALERTS` holds one row per current issue, for OEM, Zabbix, Nagios or a
scheduler job to poll:

```sql
SELECT severity, kind, db_pdb, message FROM capr_alerts ORDER BY sev_rank;
```

`cap_results.refresh` (run nightly) gives each alert a lifecycle:

![Alert states: NEW, then ESCALATED or DEESCALATED as severity changes, RESOLVED after resolve_grace_runs missed runs, REOPENED if it returns](docs/diagrams/readme/alert-lifecycle.svg)

```sql
SELECT * FROM capr_alerts_latest;       -- open, not acknowledged
EXEC cap_results.ack('<state_key>', SYSDATE + 7, 'disk ordered')
SELECT * FROM capr_weekly_digest;
SELECT * FROM capr_fit_track;           -- how each series' earlier forecasts fared
```

`CAPR_FIT_TRACK` checks every stored forecast against the value stored 30 days
later: forecasts checked, median error, bias, how often the value stayed
inside the band issued then, the factor that band needed, and a `reliability`
grade (`GOOD`, `WIDE`, `BIASED`, `UNKNOWN`). The reports print it (text section
9, one line per HTML card, the briefing, a CSV). It needs about a month of
nightly `cap_results.refresh` runs, and it changes no forecast and no alert.

`report/notify.sh` delivers the changes from cron: one mail or webhook message
per run that lists the new, escalated and reopened alerts by target. It keeps
the position of the last delivery in a state file, so an event is sent once.
Events of an alert you acknowledged are skipped (`--include-acked` sends them).

```sh
report/notify.sh "/ as sysdba" --container PDB1 --schema AWRCAP --dry-run   # print, send nothing
20 * * * * /opt/awrcap/report/notify.sh "/ as sysdba" --container PDB1 --schema AWRCAP --mail-to dba@example.com
```

Alert kinds: [Usage → Alerts](https://davidbudac.github.io/awr-capacity-forecast/usage.html#alerts).

## Scheduling

![One night: CAP_NIGHTLY_JOB at 01:00 runs PURGE (old copies and refresh runs), RETRAIN, REFRESH and SPOOL one after another; a repository also runs CAP_COLLECT_JOB hourly at :05](docs/diagrams/readme/nightly.svg)

```sql
@install_jobs.sql                         -- jobs are created disabled
EXEC DBMS_SCHEDULER.ENABLE('CAP_NIGHTLY_JOB')
```

## Configuration

```sql
UPDATE cap_config SET cfg_value = 0.70 WHERE cfg_name = 'r2_gate';
SELECT * FROM cap_cfg_check WHERE status <> 'OK';
```

A re-install keeps your values. `CAP_TBSPC_OVERRIDE` sets a tablespace's real
ceiling (when autoextend `maxsize` exceeds the storage), excludes one, or
gives it its own thresholds. `CAP_TBSPC_FAMILY` names tablespaces that belong
to a family when their names do not say so. `CAP_DISK_OVERRIDE` sets the free
space of the disk the datafiles share, for the shared-disk forecast
(`dtf_shared`, the `DISK_FULL` alert) when the suite cannot derive it. All knobs:
[Reference → Configuration](https://davidbudac.github.io/awr-capacity-forecast/reference.html#config).

## Testing

A deterministic fixture with closed-form expected values, in a throwaway schema:

```sql
@test/fixture_install.sql
DEFINE deploy_mode = 'fixture'
@install.sql
@test/run_test.sql          -- exits non-zero on any failure
```

`test/check.sh` runs every check that needs no database: the generated-file
checks, the lints, `test/docs_lint.sh` (the docs against the DDL) and the
offline tests. The GitHub workflow
`.github/workflows/check.yml` runs it on every push and pull request. A second job
checks the control center (`app/`). CI runs no SQL: the fixture suite (about 100 minutes) and the other database
levers run on the maintainer's 19.27 test database before a release, and
[Testing](https://davidbudac.github.io/awr-capacity-forecast/testing.html#own-db)
says how to run them on yours.
More: [Testing](https://davidbudac.github.io/awr-capacity-forecast/testing.html).

## Project

[CHANGELOG.md](CHANGELOG.md) lists the changes per release,
[CONTRIBUTING.md](CONTRIBUTING.md) how to change and test the suite,
[SECURITY.md](SECURITY.md) what it stores and how to report a vulnerability.
`dev/` holds the development record (the milestone log and work orders);
nothing in it is needed to install or run the suite. MIT licence.
