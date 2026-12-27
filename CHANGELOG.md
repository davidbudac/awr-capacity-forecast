# Changelog

User-visible changes per release. The suite records its release in the
knob `suite_version` (`doctor.sql` prints it). A release that changes no
database object keeps the number of the one before. The milestone log behind
each release is `dev/PLAN.md`.

## 27.3 (2026-12-27): the control center in grey

### Upgrade notes

- Nothing to run in the database: no object changed since 27.1, and
  `suite_version` still reads 27.1.

### Changed

- Control center: a neutral grey theme, light and dark, in place of the green
  one, so that only what runs or fails has a colour. The sidebar is light in
  the light theme.
- Control center: a new icon for the desktop app.

### Fixed

- Control center: a schedule that keeps its last N runs could delete the newest
  one instead of the oldest when both were created in the same millisecond.
- Control center: on macOS the desktop app's name no longer wraps beside the
  window's buttons.

## 27.2 (2026-12-25): a control center

### Upgrade notes

- Nothing to run in the database: no object changed since 27.1, and
  `suite_version` still reads 27.1. Coming from 27.0, follow the upgrade notes
  of 27.1.

### Added

- Control center: a web app and a desktop app over the repository
  ([docs/app.html](docs/app.html), [app/README.md](app/README.md)). Its control
  room draws what runs, where, and what is due, and is where databases, jobs and
  channels are switched, started and stopped. The other pages show the
  forecasts, alerts, anomalies, memory verdicts, models, targets and knobs, run
  and schedule the reports, the drill-downs, the health check, collect, refresh
  and training, and send alerts and reports to mail, Slack, Teams, PagerDuty, a
  webhook or a folder. HTTP API, Prometheus and calendar feeds. The page also is
  the guide to start it, run it as a service or a container, open it to a team,
  update, back up and repair it. Opt-in, outside `install.sql`, no object in the
  database.

### Fixed

- `create_owner.sql` grants CREATE SEQUENCE. A new owner without it could not
  install in repository mode (`CAP_TARGET` has an identity column:
  ORA-01031). `doctor.sql` checks it. An existing owner has it already.
- The HTML report over a fleet named itself after its first database. It now
  says how many databases it covers.

## 27.1 (2026-12-17): fixes after a review of 27.0

A review of 27.0 before a wider announcement found defects in every layer.
This release fixes them. `suite_version` reads 27.1.

### Upgrade notes

- Run `@install.sql` over the existing install, as before. The persisted
  tables and the operator's knob values stay. A new column of a persisted
  table is added in place.
- Some numbers change on purpose (see "Changed results"). To compare with
  27.0, set `worst_case_model` to 0 for the old tablespace worst case.
- An install whose `alert_modes_series` is 1, the former default, moves to
  the new default 2 (any other value stays). To keep the TRAILING mode, set
  it to 1 again after the upgrade, or to 3 for both.
- ELK: the index template gained the field `cap.key`. Run `elk/setup.sh`
  (with `--purge-anomaly-docs`) before the next export, or Elasticsearch
  rejects the new documents.
- Grafana: the compose file binds to 127.0.0.1 and turns anonymous access
  off by default. Set `BIND_ADDR` / `GF_ANONYMOUS` in `grafana/.env` to keep
  the old behaviour, and `ORDS_ALIAS` when your ORDS alias is not `awrcap`.

### Changed results

- Tablespace worst case: by default (new knob `worst_case_model` = 1) the
  wider of the regression band and the daily-rate model, as the standalone
  query already did. It moves `days_to_full_lo`, `add_by_day`, `need_gib_*`,
  the bands and the shared disk's worst case. It is no longer called a 95%
  figure.
- An accelerating tablespace (`accel_ratio` at or above the new knob
  `accel_ratio_min`, 1.5) has a worst-case rate of at least its recent
  slope (new column `worst_slope_bpd`). With Theil-Sen the worst case is
  never later than the expected case.
- CYCLIC needs three cycle peaks. A window with fewer falls back to the
  purge-reset fit, so it gets a `days_to_full` and can raise `TBSPC_FULL`.
  The CYCLIC `TBSPC_FULL` message names the peak it is anchored on.
- A tablespace graded `INSUFFICIENT_HISTORY` no longer counts as a grower
  on the shared disk.
- `PROCESSES` / `SESSIONS` read the current utilization, not the high-water
  mark since instance startup (new column `hwm_value`; the near-limit rule
  still judges the worst instance's mark, and its message then says
  "peaked at N% of its limit on instance I (database now M%)").
- A series fit may meet `r2_gate` on its R² after the weekday and weekend
  means are taken out (new knob `series_deseason` = 1, new column
  `r2_deseasoned`; 0 = the plain R² only). The current utilization follows
  the week, and the swing kept R² low on a real trend, which held
  `SERIES_LIMIT` back.
- The series forecast (`CAPF_SERIES_FORECAST`) is anchored on the median of
  the last `shift_days` complete days carried along the slope (new column
  `anchor_value`), not on the last day alone.
- Tablespace families: the filling member is the one whose calendar period
  holds the family's last day, and a member needs a rise of
  `abs_floor_bytes` to count as grown. The trend test across members uses
  the exact t value for small samples.
- Tablespace limit = the larger of `maxsize` and the current size (also in
  the standalone queries). One row per tablespace name a day, UNDO and TEMP
  left out before the last sample is picked.
- A PDB with its own `cpu_count` is judged against it. The peak window is
  judged on the hour of the interval. A snapshot without its per-container
  rows no longer pulls in CDB-wide totals for that one database.
- Anomalies: the series alert mode defaults to SAME_DOW (`alert_modes_series`
  = 2). A HIGH series level anomaly is WARN only with at least
  `anom_warn_min_days` (2) flagged days or a robust z of `anom_warn_z_factor`
  (2) times `mad_k`, otherwise INFO. The newest, partial day is not scored
  for tablespace growth and `DB_SIZE_GB`. An episode is split where its
  direction changes. No percentage is printed when the baseline is below the
  series' floor. A HIGH at or below 0 on a growth kind is INFO.
- Memory verdicts: a PGA target suggestion also says when
  `pga_aggregate_limit` must rise with it; only resizes the instance did on
  its own count as pressure; a swing between the cache and the shared pool
  counts once; under ASMM an oversized pool suggests no floor
  (`POOL_SLACK_ASMM`); `UNDERSIZED` needs `mem_min_days`; a raise above
  `sga_max_size` says it needs a restart; buffer cache advisor intervals
  with a resize are dropped; a switched-off advisor reads `ADVISOR_OFF`.

### Alerts and results

- New alert event `RECURRED`: a new episode on an alert that is still open
  writes an event and clears the acknowledgement. `notify.sh` sends it.
- `DATA_STALE` also fires for a target that was never collected.
- Alerts of a retired database or a disabled target are no longer listed,
  so their states resolve.
- The nightly PURGE step also trims the results tables (new knob
  `results_retention_days`, 400; 0 keeps them).
- `CAPD_DBTIME_DAILY` no longer runs the host CPU aggregate once per
  snapshot interval when the optimizer underestimates the intervals (seen on
  the 150-day demo data once its tables had statistics: the view took 7
  minutes, `cap_results.refresh` 23 instead of 8). Same rows as before.

### Install, removal and safety

- `target/prepare.sql` stops when `CONTROL_MANAGEMENT_PACK_ACCESS` lacks
  `DIAGNOSTIC`, unless `DEFINE license_ack = Y`. `target/check.sql` reads no
  AWR without the pack.
- New `target/unprepare.sql` drops a reader. `uninstall.sql` drops no user;
  it prints the `DROP USER` for the owner and the reader step for each
  target, and stops before any drop when it cannot write its replay file.
- `install.sql` refuses `CURRENT_SCHEMA` SYS or SYSTEM.
- `install.sh` puts a repository or fixture install into the one open PDB
  when it connects to `CDB$ROOT`; `CONTAINER=CDB$ROOT` keeps the root (not
  recommended). The demo profile creates its own owner `AWRCAP_DEMO`.
- An existing reader keeps its password (`READER_RESET=Y` sets a new one).
  A generated reader password is 28 random characters from `DBMS_CRYPTO`
  and stays in a bind variable. `quickstart.sh`, `run_report.sh` and
  `notify.sh` send the login on standard input, not on the command line.
- `revoke_local_grants.sql` prints the revokes of an earlier local-mode install and
  runs them only with `DEFINE revoke_local = Y`.
- The loopback link uses the local listener's host.
- `doctor.sql` fails without a direct `CREATE TABLE` grant or a quota, and
  warns on a job that runs too long.
- `install_jobs.sql` keeps each job's enabled state on a re-run, refuses
  while the nightly job runs, and gives both jobs a `max_run_duration`.

### Repository

- New `cap_repo.set_address` (move a target, keep its copies),
  `cap_repo.rewind` (a target whose snapshot ids went backwards) and
  `cap_repo.remove_target(name, dbid)` (release one DBID).
- `discover` registers only a target's own DBIDs; imported AWR is logged
  `IGNORED`. Concurrent collects, refreshes and trainings no longer collide.
- `cap_repo.ping`, `reader_expiry` and `collect` no longer return with a
  transaction open (closing a database link opens one on 19c). A SYSDBA
  session that went on to another container stopped on it with ORA-65023.

### Reports

- The report drivers stop with ORA-20004 and a hint when the suite is not
  installed in the current schema.
- HTML: the data block is escaped (a `<` in a name cannot break the page),
  a forecast date shows its year when it is not the report's year, and the
  counts agree with the text report. Horizons past ten years print
  `> 10 y`.
- `run_report.sh --keep` rotates per report kind and file stem. The CSV
  step needs no `sed -i`. A SNAPSHOT CSV run writes the stored alert list.
- `drill_tbspc.sql` matches names case-insensitively and says when nothing
  matched. The briefing names the series it summarises.

### Integrations

- ELK is documented as a reference integration with its own Logstash input
  (`elk/logstash/awrcap_input.conf`); the current-state tiles count one row
  per key; `setup.sh` changes the space's time zone only with `--set-utc`.
- Grafana: safe defaults (above), pinned image and plugin versions, the
  limit drawn as a saturation line.
- The APEX application is labelled experimental: its import has not been
  verified since 2026-11.
- `grafana/ords/awrcap_module_drop.sql` also deletes the OAuth clients.

### Documentation and project

- Licensing (Enterprise Edition and the Diagnostics Pack), the
  not-an-Oracle-product notice and the tested scope (19.27, single instance,
  CDB, Linux) are stated before any install command.
- New `CONTRIBUTING.md` and `SECURITY.md`. The milestone log and the work
  orders moved to `dev/`.
- Tests: the levers take their host from `AWRCAP_TEST_SSH` /
  `AWRCAP_TEST_PDB` / `AWRCAP_TEST_SID`; new lints for the 19c syntax floor,
  script syntax and lab details; `run_test.sql` refuses a fixture loaded on
  another day or a non-fixture schema (`run_test_ml.sql` the latter); new levers for the production seam,
  the repository purge and an upgrade from the previous tag.

## 27.0 (2026-12-15)

First public release. The number continues the project's internal
milestone count; there were no public releases before it.

- Tier 1 forecasts in SQL: tablespaces (days to full with worst and best
  case, restart after a purge or where growth stopped or began, CYCLIC
  windows, families of period tablespaces, one shared disk), host and DB
  CPU (deseasoned, level shifts), fixed limits (processes, sessions, PGA,
  redo against the FRA, DB size, ASM, TEMP, UNDO) and I/O rates.
- Tier 2 (optional): OML exponential smoothing as a second opinion, with a
  holdout backtest.
- Anomalies: median and MAD against three baselines (trailing, same
  weekday, same hour of the week).
- Memory sizing verdicts from Oracle's advisors and observed symptoms.
- Repository mode only: each measured database gets a read-only reader; a
  repository copies its AWR over a database link and keeps 400 days.
- Results layer: stored runs, alert lifecycle with acknowledgements, a
  forecast track record, SNAPSHOT reports.
- Reports: text, HTML, one-page briefing, CSV, drill-downs; `notify.sh`
  for mail and webhooks; ORDS / Grafana, ELK, APEX and OEM integrations.
