# Security

## Reporting a vulnerability

Report it privately through GitHub: the repository's **Security** tab,
**Report a vulnerability**. Please do not open a public issue for it.
Include the release (`SELECT cfg_value FROM cap_config WHERE cfg_name =
'suite_version'`), the Oracle release and what an attacker gains. Expect a
first answer within two weeks. Only the newest release gets fixes.

## What the suite holds and where

The suite runs inside Oracle Database with the privileges listed in
`docs/index.html` ("Privileges"). It holds these secrets and data:

| What | Where | Who can read it |
|------|-------|-----------------|
| Each target reader's password | In the private database link `cap_repo.add_target` creates in the owner's schema (Oracle keeps it in the data dictionary) | SYS; any session of the owner can use the link |
| A generated reader password (standalone path) | A SQL\*Plus bind variable while `target/self.sql` runs. The `CREATE USER` and `CREATE DATABASE LINK` statements carry it as a literal, as Oracle requires | A SYS audit trail that records statement text |
| Passwords typed into `install.sh` (`CAP_OWNER_PW`, `CAP_READER_PW`) | The generated driver file, mode 600, deleted at the end of the run | The OS user that runs it |
| The ORDS OAuth client id and secret (Grafana path) | Printed once by `grafana/ords/awrcap_client.sql`; you keep them in the gitignored `grafana/.env` | Anyone who can read that file or the Grafana data source |
| Elasticsearch and Kibana passwords (ELK path) | Environment variables of `elk/setup.sh` and of Logstash | The OS users that run them |
| A webhook URL (`report/notify.sh`) | `AWRCAP_WEBHOOK_URL` or a file named by `--webhook-file`; passed to curl on standard input, never printed | The OS user that runs it |
| Control center (`app/`): the owner's password per repository, channel secrets | In `control-center.db` of its data folder, encrypted with AES-256-GCM. The key is `AWRCAP_SECRET_KEY`, or `secret.key` in the same folder (mode 600) | The OS user that runs it |
| Control center: passwords of its users, API tokens, sessions | The same file, as scrypt and SHA-256 hashes | Nobody can read them back |
| Copied AWR (`CAP_H_*`) | The owner's schema | The owner, SYS, and anyone the owner grants |

No `CAP_*` table stores a password. The copied AWR holds performance
statistics, tablespace, segment and container names, host names and
instance parameters of every measured database, kept for
`repo_retention_days` (400). It holds no SQL text and no table data. Treat
the owner's schema as you treat the AWR it copies.

## Privileges, in short

- Each measured database gets one read-only common user: `CREATE SESSION`,
  direct `SELECT` on the AWR views it copies and
  `CDB_TABLESPACE_USAGE_METRICS`, and `CONTAINER_DATA = ALL`. It owns
  nothing. `target/unprepare.sql` removes it.
- The owner has direct system grants only: no `ANY` privilege, no DBA role,
  no `ALTER SYSTEM`, no AWR grant. Its packages run with definer's rights.
  `install.sql` refuses to install into SYS or SYSTEM.
- The ORDS module answers only with a bearer token of a client that holds
  the role `awrcap_reader`. Over plain HTTP the secret and the token travel
  unencrypted: put ORDS behind TLS outside a lab.
- The control center acts as the suite's owner in the database, whoever is
  signed in; its own roles (viewer, operator, administrator) decide who may
  start what. It binds to 127.0.0.1 and speaks HTTP: put a TLS proxy in front
  of it for others. On a wider address, or with
  `AWRCAP_PUBLIC_URL` set, the first administrator needs the setup code from
  the server's log. Behind a proxy without that variable it cannot tell that
  others reach it: create the administrator before the proxy opens.
- The Grafana compose file binds to 127.0.0.1 and has anonymous access off
  by default.

## In the repository

No tracked file holds a login (`test/lint_secrets.sh`) or a detail of the
author's lab (`test/lint_lab.sh`). Examples use placeholders.
