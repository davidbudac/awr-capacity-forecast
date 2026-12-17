# Contributing

Issues and pull requests are welcome. A pull request is merged when
`test/check.sh` passes and the fixture suite passed on a 19c database.

## The rules of the code

`CLAUDE.md` holds the full working notes. The rules a change must keep:

1. Read-only against AWR. The suite writes only its own `CAP_*` tables and
   OML models; every report and view only selects.
2. Analytics read AWR only through the `CAPV_*` seam, so the fixture and a
   real repository give the same SQL above it (`test/lint_dba_hist.sh`).
3. Thresholds are knobs in `CAP_CONFIG`, read through the view `CAP_CFG`. A
   new knob is a seed row, a `CAP_CFG` column and a `CAP_CFG_CHECK` rule in
   `ddl/05_config.sql`, and a row in the knob table of
   `docs/reference.html`.
4. Oracle 19c syntax only, and every analytic window partitions by `dbid`
   (`test/lint_19c_floor.sh`, `test/lint_dbid_windows.sh`).
5. Every number a change adds or alters has a closed-form assertion in
   `test/run_test.sql` (Tier 2: `test/run_test_ml.sql`), computed from how
   the fixture is built, not from the view's output. Generated files are
   rebuilt with their builder, never edited (`repository/build.py`,
   `report/html/build.py`, `apex/build.py`, `grafana/build_*.py`,
   `elk/kibana/build_*.py`, `docs/diagrams/readme_svgs.py`).

The docs move with the code: the sentences in `README.md` and `docs/*.html`
that describe what you changed, in the same pull request. No tracked file
holds a login or a host, path or address of your own environment
(`test/lint_secrets.sh`, `test/lint_lab.sh`).

## Checks without a database

```sh
test/check.sh          # every lint, the generated-file checks, the docs lint, the offline tests
test/check.sh -v lint_ # only the lints, with their output
```

It needs bash, git, python3 and node; shellcheck when installed. The GitHub
workflow runs the same script on every push and pull request. CI runs no
SQL.

## Tests on a database

The fixture suite installs the whole stack over designed data in a
throwaway schema and checks closed-form results. It needs Oracle Database
19c with OML, a PDB, and SYSDBA on the database host. `run_test.sql` takes
about 100 minutes on 2 vCPUs and must not cross midnight on the database
host (the fixture is anchored to the day it was loaded).

By hand, as described in
[Testing → On your own 19c database](https://davidbudac.github.io/awr-capacity-forecast/testing.html#own-db):

```sql
@test/fixture_install.sql
DEFINE deploy_mode = 'fixture'
@install.sql
@test/run_test.sql
```

Or with the levers, which run `test/check.sh`, copy the checkout to the
database host over ssh and run the steps there as SYSDBA with
`CURRENT_SCHEMA` set. They read the host from the environment:

| Variable | Meaning | Default (the author's test VM) |
|----------|---------|--------------------------------|
| `AWRCAP_TEST_SSH` | ssh command that reaches the Oracle software owner, destination last | `ssh -p 2200 oracle@dbmint` |
| `AWRCAP_TEST_PDB` | the PDB the schemas live in | `PDB1` |
| `AWRCAP_TEST_SID` | `ORACLE_SID` on the host | `cdb1` |

| Lever | What it runs |
|-------|--------------|
| `test/dbmint_harness.sh <SCHEMA> [--ml] [--smoke] [--parity]` | fixture, install, `run_test.sql` (`--ml`: Tier 2 too), as a detached run; `--attach` follows it |
| `test/standalone_test.sh <SCHEMA>` | the standalone queries against their own fixture |
| `test/snapshot_parity.sh <SCHEMA>` | LIVE and SNAPSHOT reports agree |
| `test/dbmint_upgrade.sh <SCHEMA> [--from TAG]` | an upgrade from the previous release |
| `test/dbmint_copy_check.sh <SCHEMA>` | a repository's copies equal the target's AWR |
| `test/dbmint_scale.sh <SCHEMA> <K>` | timings with K synthetic targets |
| `test/dbmint_seam_test.sh <SCHEMA>` | the production seam over designed AWR copies |
| `test/dbmint_repo_test.sh <SCHEMA>` | the repository's deleting writers (purge, rewind) |

Use one schema per concurrent run. A run needs about 1.5 GB of
`pga_aggregate_limit` headroom per session.

## Commits

Small commits with an imperative title and a body that says what changed
and why. User-visible changes get a line in `CHANGELOG.md`.
