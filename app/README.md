# Control center

A web app and a desktop app over the suite's repository database. It shows what
the views compute, runs what the scripts and packages do, and sends the results
on: reports, schedules, collection, refresh, models, alerts, targets, knobs.

It adds nothing to the database. Every number comes from the `CAPR_` views and
tables, every change goes through `cap_repo`, `cap_results`,
`cap_forecast_ml`, `DBMS_SCHEDULER` or one of the operator tables. The app keeps
its own users, schedules, channels and report files in a folder on the machine
that runs it.

The tour with screenshots is
[docs/app.html](https://davidbudac.github.io/awr-capacity-forecast/app.html).

## Run it

Each way needs a network path to the repository's listener and the password of
the suite's owner. None needs an Oracle client.

**Web app, from a checkout.** Node.js 24 or later.

```sh
cd app
npm ci
npm run build
npm start                    # http://127.0.0.1:7820
```

**Web app, in a container.** From the repo root:

```sh
docker compose -f app/compose.yml up -d --build
docker logs awrcap-control-center           # prints the setup code
docker stop awrcap-control-center           # and: docker start awrcap-control-center
```

A database on the docker host itself is `//host.docker.internal:1521/<service>`.

**Desktop app.** `npm run desktop` starts it from the checkout. `npm run dist`
builds an installer for the system it runs on into `app/release/` (AppImage and
deb, dmg, or an exe installer).

Then, in the app:

1. Create the administrator. A server that others can reach asks for the setup
   code from its log.
2. Give the suite's owner a password if it has none. `quickstart.sh` creates it
   without one, and the login fails with ORA-01017:
   `ALTER USER awrcap IDENTIFIED BY "<password>";` as SYSDBA in its PDB.
3. Connect the repository: `//host:port/service`, the owner, its password. The
   app installs the suite into an empty schema. The owner itself comes from
   `create_owner.sql`, which needs SYSDBA and is not run from the app.

The guide has every step with its output and pictures, and the rest of running
it:
[first start](https://davidbudac.github.io/awr-capacity-forecast/app.html#first),
[as a service](https://davidbudac.github.io/awr-capacity-forecast/app.html#service),
[TLS proxy](https://davidbudac.github.io/awr-capacity-forecast/app.html#network),
[settings](https://davidbudac.github.io/awr-capacity-forecast/app.html#settings),
[update, backup, lost password](https://davidbudac.github.io/awr-capacity-forecast/app.html#care),
[errors and what to do](https://davidbudac.github.io/awr-capacity-forecast/app.html#trouble).
In the checkout it is `docs/app.html`.

## Roles

| Role | May |
|------|-----|
| Viewer | read everything, run reports, drill-downs and the health check |
| Operator | also collect, refresh, train, acknowledge alerts, change knobs and jobs, manage schedules |
| Administrator | also connections, targets, channels, users, install, purge |

The role is the app's. In the database every action runs as the suite's owner.

## Integrations

- **Channels.** Email, Slack, Microsoft Teams, PagerDuty, a signed webhook, a
  folder. Alert rules pick by severity, kind and target; schedules attach their
  report. A message waits in the app's own store until its channel took it: it is
  tried again for a day, and a restart loses none.
- **HTTP API.** Everything the pages do, under `/api/v1`, described by
  `/api/v1/openapi.json`. Create a token under Settings and send it as
  `Authorization: Bearer <token>`.
- **Prometheus.** `/metrics`, with a token.
- **Calendar.** `/calendar.ics?token=<token>` holds the day each tablespace and
  disk fills.
- **Elasticsearch.** The task "Elasticsearch export" writes the documents of
  `elk/export_capacity.sql` into a folder Filebeat reads.

A webhook with a secret carries `x-awrcap-timestamp` and `x-awrcap-signature`:
`sha256=` and the HMAC-SHA256 of `<timestamp>.<body>`.

## How it is built

```
shared/     what the server and the pages agree on: rows, tasks, channels
server/     Hono over HTTP, node:sqlite for the store, node-oracledb (thin)
  oracle/     the gateway (one pool per connection), datasets, operations
  sqlplus/    the SQL*Plus engine (its own README)
  tasks/      everything that runs, with its log and files
  notify/     channels, alert rules, deliveries
web/        React, no component library beyond Radix and cmdk
  board/      the control room: model.ts turns the reads into a state (pure, tested),
              layout.ts places it, board.tsx draws and switches it; tank, dial, alert panel, tape
  charts/     time series, stacked areas, runway
electron/   the window, tray and notifications around the same server
dev/        build scripts, the engine's parity check, the demo fleet
```

The reports are not rewritten. `server/sqlplus` runs this repository's `.sql`
drivers and prints what SQL\*Plus 19c prints, byte for byte;
`dev/sqlplus_parity.sh` compares the two. A change to a report is a change to
its `.sql` file.

Collect, refresh and training run as one-off `DBMS_SCHEDULER` jobs named
`CAP_CC_<id>`, so they go on when the app stops, and the app picks them up again
when it starts.

A new report or operation is a row in `server/tasks/kinds.ts`, a new channel one
in `server/notify/channels.ts`, a new view one in `server/oracle/datasets.ts`.
The pages, the scheduler, the API and the command palette read those tables.

A refresh whose session was killed leaves its `CAP_RUN` row at RUNNING. The
server tells the two apart by the lock a live refresh holds on `CAP_FIT_HIST`
and calls the dead one `STOPPED`.

## Develop

```sh
npm run dev            # server on 7820, pages on 7821 with hot reload
npm run check          # types and unit tests
npm run test:ui        # the built app in Chrome, without a database
xvfb-run -a npm run test:desktop   # the packaged desktop app, after npm run dist
npm run check:live -- http://127.0.0.1:7820 <API token>   # every read against its real repositories
```

`npm run test:ui` needs `npm run build` first. None of the tests has an Oracle, so
run `check:live` after a change to any SQL of the server. A viewer token is enough.
With a connection's name and `--writes` it also changes knobs, overrides, jobs,
acknowledgements and targets there and puts each back.
`dev/demo_fleet.sql` fills a throwaway schema with four designed databases; the
screenshots show it.
