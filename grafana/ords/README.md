# ORDS module for Grafana

`awrcap_module.sql` publishes the suite's `CAPR_*` views as the ORDS REST
module `awrcap`. The endpoints and their columns are defined in
[`../API.md`](../API.md). Every handler is a `GET` that returns all matching
rows in one response (`p_items_per_page => 0`, verified on ORDS 26.3: a
1251-row response came back with `"hasMore":false`).

The module writes only ORDS metadata (in `ORDS_METADATA`). The handlers run
read-only `SELECT`s against the suite views. The module is protected by the
ORDS privilege `awrcap.read`, which requires the ORDS role `awrcap_reader`:
every handler answers 401 without a bearer token (verified on ORDS 26.3).

## Scripts

| Script | What it does |
|---|---|
| `awrcap_module.sql [schema] [alias] [PROTECTED\|PUBLIC]` | REST-enables the schema (URL alias defaults to the lower-case schema name, `p_auto_rest_auth => FALSE`), defines the `awrcap` module (base path `/awrcap/`) with seventeen JSON GET handlers and the Prometheus `metrics` handler, creates the role `awrcap_reader` when it is missing and defines the privilege `awrcap.read` over the module. Running it again replaces the module and the privilege and keeps the role and its clients. `PUBLIC` deletes the privilege instead: the handlers are then open to anyone who reaches ORDS. |
| `awrcap_client.sql [schema] [client] [e-mail]` | Creates the OAuth2 client (`client_credentials`, default name `awrcap_grafana`), grants it `awrcap_reader` and prints `ORDS_CLIENT_ID=` and `ORDS_CLIENT_SECRET=`. Running it again replaces the client: a new id and secret. It uses `ORDS_SECURITY` where that package exists (verified on ORDS 26.3) and the older `OAUTH` package otherwise (that branch is written from the documented API and was not run). |
| `awrcap_module_drop.sql [schema] [client]` | Deletes the documented OAuth2 clients `awrcap_grafana` and `awrcap_prometheus` (`API.md`), and `client` when given (one created under another name), then the privilege, the module and the role. The schema stays REST-enabled. Whatever is already gone is skipped. |

An argument given as `-` is skipped (never as the last word of the line:
SQL*Plus reads a trailing `-` as line continuation). The scripts take the
schema from `&1`, or from `CURRENT_SCHEMA` when `&1` is not given. When the session user is the schema owner, the scripts call
`ORDS.*`. Any other user calls `ORDS_ADMIN.*` with `p_schema`. That user needs
`ORDS_ADMINISTRATOR_ROLE` or `EXECUTE ANY PROCEDURE`. SYSDBA has the second.

```
-- as the owner
SQL> @grafana/ords/awrcap_module.sql
-- as SYSDBA, in the PDB that holds the suite
SQL> ALTER SESSION SET CONTAINER = PDB1;
SQL> @grafana/ords/awrcap_module.sql AWRCAP
SQL> @grafana/ords/awrcap_client.sql AWRCAP
```

`awrcap_client.sql` prints the secret once and ORDS keeps only its hash.
Send the output to a file only you can read, for Grafana the gitignored
`grafana/.env`:

```
(umask 077; sqlplus -S -L / @grafana/ords/awrcap_client.sql | grep '^ORDS_CLIENT_' >> grafana/.env)
```

A client exchanges its id and secret for a bearer token at
`/ords/<alias>/oauth/token` (HTTP Basic, `grant_type=client_credentials`,
valid 3600 s by default). `REGISTER_CLIENT` registers no secret unless it is
given `ords_types.oauth_client_secret()`, which has ORDS generate one and
return it (verified 26.3).

ORDS caches a module's metadata for a few seconds. After a change of access
(`PUBLIC` to `PROTECTED` or back) a request can still get the old answer for
that long: one read 200 six seconds after the module was protected again,
and 401 from then on (26.3).

The `from` and `to` query parameters are mapped to the bind variables
`:p_from` and `:p_to` with `DEFINE_PARAMETER`, because `:from` and `:to` are
not legal bind names. `kind`, `db` and `series` bind implicitly.

`from` and `to` are parsed with
`TO_TIMESTAMP_TZ(…, 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZR')`. This mask accepts both
`2026-10-01T00:00:00Z` and the `2026-10-01T00:00:00.000Z` that Grafana's
`${__from:date:iso}` sends. A daily point is in range when
`TRUNC(from) <= ts <= to`. When `from` is missing, it defaults to
`TRUNC(SYSDATE) - 120`. When `to` is missing, it defaults to `SYSDATE`. A
request without `kind` on `series` or `forecast` returns an empty `items`
array.

`target_name` comes from one join (`c_tgt` in the script: the dbid's target
from `CAPR_CONTAINER`). A handler that drives from alias `t` and ends its
`FROM` with it gets the column and the `target=` filter.

## Installing ORDS in Docker

A recipe for a database where ORDS is not installed yet: ORDS runs in the
`grafana/docker-compose.yml` container and is installed with a dedicated
admin user instead of SYS. It was done this way against Oracle 19.27 with
the ORDS 26.3.0 image the compose file pins. Replace the placeholders:
`<db-host>`, `<port>`, `<pdb-service>`, `<PDB>`, the suite schema
`<SCHEMA>` (its URL alias `<alias>` is its lower-case name).

1. Take the installer-privileges script from the image and copy it to a
   place where SQL*Plus on the database host can read it.

   ```
   docker run --rm --entrypoint cat container-registry.oracle.com/database/ords:26.3.0 \
       /opt/oracle/ords/scripts/installer/ords_installer_privileges.sql > ords_installer_privileges.sql
   ```

2. Choose two passwords and keep them in a file only you can read, outside
   the repository or in the gitignored `grafana/.ords.env`:
   `ORDS_INSTALLER_PASSWORD` and `ORDS_PUBLIC_USER_PASSWORD`.

3. As SYSDBA in the PDB that holds the suite, create the installer user and
   grant it the privileges:

   ```
   ALTER SESSION SET CONTAINER = <PDB>;
   CREATE USER ords_installer IDENTIFIED BY "<ORDS_INSTALLER_PASSWORD>";
   GRANT CREATE SESSION TO ords_installer;
   @ords_installer_privileges.sql ORDS_INSTALLER
   ```

4. Install ORDS into the PDB. This creates `ORDS_METADATA` and
   `ORDS_PUBLIC_USER`. The image's own entrypoint wants the SYS password, so
   call the `ords` CLI directly. `--password-stdin` reads two lines: the
   admin password, then the password for the new `ORDS_PUBLIC_USER`. The
   container runs as uid 54321, which must own the config directory (it
   writes there during the install and reads it when it serves).

   ```
   sudo chown -R 54321:54321 grafana/ords/config
   . grafana/.ords.env
   printf '%s\n%s\n' "$ORDS_INSTALLER_PASSWORD" "$ORDS_PUBLIC_USER_PASSWORD" |
   docker run --rm -i -v "$PWD/grafana/ords/config:/etc/ords/config" --entrypoint ords \
       container-registry.oracle.com/database/ords:26.3.0 --config /etc/ords/config install \
       --admin-user ORDS_INSTALLER --db-hostname <db-host> --db-port <port> \
       --db-servicename <pdb-service> --feature-sdw false --feature-db-api false \
       --feature-rest-enabled-sql false --log-folder /tmp --password-stdin
   ```

   `grafana/ords/config/` now holds `pool.xml`, `settings.xml` and the wallet
   with the `ORDS_PUBLIC_USER` password. Everything in it except `.gitkeep`
   is gitignored. Do not copy it, or `.ords.env`, to another host.

5. Publish the module and create the client (as SYSDBA, from the
   repository root on a host with SQL*Plus), the secret straight into
   `grafana/.env`:

   ```
   SQL> ALTER SESSION SET CONTAINER = <PDB>;
   SQL> @grafana/ords/awrcap_module.sql <SCHEMA>
   ```

   ```
   (umask 077; printf '%s\n' "ALTER SESSION SET CONTAINER = <PDB>;" \
       "@grafana/ords/awrcap_client.sql <SCHEMA>" | sqlplus -S -L / as sysdba |
       grep '^ORDS_CLIENT_' >> grafana/.env)
   ```

   Add `ORDS_ALIAS=<alias>` to `grafana/.env` unless the alias is `awrcap`.

6. Start ORDS and Grafana: `docker compose -f grafana/docker-compose.yml up
   -d`. ORDS listens on host port 8181 (`ORDS_HOST_PORT`).

7. Check the endpoints: 401 without a token, 200 with one.

   ```
   B=http://127.0.0.1:8181/ords/<alias>
   curl -s -o /dev/null -w '%{http_code}\n' $B/awrcap/containers            # 401
   TOK=$( . grafana/.env; printf 'user = "%s:%s"\n' "$ORDS_CLIENT_ID" "$ORDS_CLIENT_SECRET" |
          curl -s -K - -d grant_type=client_credentials $B/oauth/token |
          python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])' )
   curl -s -H "Authorization: Bearer $TOK" $B/awrcap/containers
   curl -s -H "Authorization: Bearer $TOK" "$B/awrcap/series?kind=TBSPC&from=2026-06-01T00:00:00.000Z&to=2026-10-17T00:00:00.000Z"
   ```

Base URL: `http://<ords-host>:8181/ords/<alias>/awrcap/`.

To remove everything, run `@grafana/ords/awrcap_module_drop.sql <SCHEMA>`
(the documented clients, the privilege, the module and the role) and
`docker compose -f grafana/docker-compose.yml down`. To remove ORDS from the
PDB, run `ords uninstall` with the same admin user.
