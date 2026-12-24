--
-- app/dev/demo_fleet.sql -- a designed fleet for the control center.
-- =====================================================================
-- Dev and demo only, in a throwaway schema. Turns the single-database story
-- of test/demo_fixture.sql into a repository with four targets, so every
-- page of the app has something to show:
--
--   ECOMPRD   the story as it is (150 days, memory chapter, tax families)
--   CRMPRD    half the load, renamed and rescaled tablespaces, 100 days
--   DWHPRD    warehouse sizes (x 6), 100 days
--   HRTEST    copied until four days ago, its collects fail: DATA_STALE
--
-- The rows go straight into the CAP_H_* copies (the mapping of
-- test/seam_fixture.sql); the targets have no link, so a real collect of
-- them fails. Order, as the owner, from the repo root:
--   SQL> @test/demo_fixture.sql
--   SQL> DEFINE deploy_mode = repository
--   SQL> @install.sql
--   SQL> @app/dev/demo_fleet.sql
--   SQL> EXEC cap_forecast_ml.train_all
--   SQL> EXEC cap_results.refresh
-- It refuses a schema that holds a target it did not make.
--
SET APPINFO OFF
SET APPINFO "AWRCAP/app/dev/demo_fleet.sql"
SET DEFINE OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
SET FEEDBACK OFF
WHENEVER SQLERROR EXIT FAILURE

DECLARE
    v_n NUMBER;
BEGIN
    SELECT COUNT(*) INTO v_n FROM cap_target
    WHERE  target_name NOT IN ('ECOMPRD', 'CRMPRD', 'DWHPRD', 'HRTEST') OR link_owned = 'Y';
    IF v_n > 0 THEN
        RAISE_APPLICATION_ERROR(-20001, 'this schema holds a real target: demo_fleet replaces every copy row');
    END IF;
    FOR t IN (SELECT copy_table FROM cap_repo_source) LOOP
        EXECUTE IMMEDIATE 'DELETE FROM ' || t.copy_table;
    END LOOP;
    DELETE FROM cap_target_dbid;
    DELETE FROM cap_target;
    DELETE FROM cap_collect_log;
    FOR t IN (SELECT table_name FROM user_tables WHERE table_name IN ('CAP_DEMO_DB', 'CAP_DEMO_TS')) LOOP
        EXECUTE IMMEDIATE 'DROP TABLE ' || t.table_name || ' PURGE';
    END LOOP;
    COMMIT;
END;
/

-- One row per database: the story's root / PDB become ROOT_ID / PDB_ID, every
-- date moves SHIFT_D days back, history starts at day FROM_DAY, LOAD_F scales
-- CPU, redo, I/O and sessions.
CREATE TABLE cap_demo_db (
    db_name VARCHAR2(20), root_id NUMBER, pdb_id NUMBER, pdb_name VARCHAR2(20),
    host_name VARCHAR2(60), from_day NUMBER, shift_d NUMBER, load_f NUMBER, with_mem VARCHAR2(1));
INSERT INTO cap_demo_db VALUES ('ECOMPRD', 3141592653, 3141592654, 'SHOP_PDB', 'db-prod-01.example.com',  0, 0, 1,    'Y');
INSERT INTO cap_demo_db VALUES ('CRMPRD',  2718281828, 2718281829, 'CRM_PDB',  'db-prod-02.example.com', 50, 0, 0.52, 'N');
INSERT INTO cap_demo_db VALUES ('DWHPRD',  1618033988, 1618033989, 'DWH_PDB',  'dwh-prod-01.example.com', 50, 0, 0.83, 'N');
INSERT INTO cap_demo_db VALUES ('HRTEST',  1414213562, 1414213563, 'HR_PDB',   'db-test-07.example.com', 60, 4, 0.31, 'N');

-- Which story tablespace becomes which, with its used and ceiling factors.
CREATE TABLE cap_demo_ts (
    db_name VARCHAR2(20), src VARCHAR2(30), name VARCHAR2(30), used_f NUMBER, max_f NUMBER);
INSERT INTO cap_demo_ts
SELECT 'ECOMPRD', tablespace_name, tablespace_name, 1, 1 FROM (SELECT DISTINCT tablespace_name FROM cap_fixture_tablespace);
INSERT INTO cap_demo_ts
SELECT d.db_name, t.tablespace_name, t.tablespace_name, 1, 1
FROM   cap_demo_db d
CROSS  JOIN (SELECT DISTINCT tablespace_name FROM cap_fixture_tablespace
             WHERE  tablespace_name IN ('SYSTEM', 'SYSAUX', 'UNDOTBS1')) t
WHERE  d.db_name <> 'ECOMPRD';
INSERT INTO cap_demo_ts VALUES ('CRMPRD', 'ORDERS_DATA',     'CONTACTS_DATA',   0.42, 0.47);
INSERT INTO cap_demo_ts VALUES ('CRMPRD', 'ORDERS_IDX',      'CONTACTS_IDX',    0.38, 0.55);
INSERT INTO cap_demo_ts VALUES ('CRMPRD', 'SESSION_STORE',   'CAMPAIGN_TMP',    0.60, 0.60);
INSERT INTO cap_demo_ts VALUES ('CRMPRD', 'PRODUCT_CATALOG', 'REFERENCE_DATA',  0.80, 0.80);
INSERT INTO cap_demo_ts VALUES ('CRMPRD', 'ANALYTICS_STAGE', 'ACTIVITY_LOG',    0.55, 0.36);
INSERT INTO cap_demo_ts VALUES ('DWHPRD', 'ORDERS_DATA',     'FACT_SALES',      6.20, 6.90);
INSERT INTO cap_demo_ts VALUES ('DWHPRD', 'ORDERS_IDX',      'FACT_SALES_IDX',  5.10, 6.00);
INSERT INTO cap_demo_ts VALUES ('DWHPRD', 'ANALYTICS_STAGE', 'STAGE_LANDING',   3.40, 2.10);
INSERT INTO cap_demo_ts VALUES ('DWHPRD', 'CUSTOMER_DATA',   'DIM_CUSTOMER',    2.00, 2.30);
INSERT INTO cap_demo_ts VALUES ('DWHPRD', 'SESSION_STORE',   'ETL_WORK',        4.00, 4.00);
INSERT INTO cap_demo_ts VALUES ('HRTEST', 'ORDERS_DATA',     'HR_DATA',         0.05, 0.09);
INSERT INTO cap_demo_ts VALUES ('HRTEST', 'AUDIT_TRAIL',     'HR_AUDIT',        0.10, 0.22);
COMMIT;

CREATE OR REPLACE VIEW cap_demo_snap AS
SELECT d.db_name, d.root_id, d.pdb_id, d.shift_d, d.load_f, d.with_mem,
       s.dbid AS src_dbid, s.instance_number, s.snap_id,
       s.begin_interval_time - NUMTODSINTERVAL(d.shift_d, 'DAY') AS begin_t,
       s.end_interval_time   - NUMTODSINTERVAL(d.shift_d, 'DAY') AS end_t,
       s.startup_time        - NUMTODSINTERVAL(d.shift_d, 'DAY') AS start_t
FROM   cap_fixture_snapshot s
CROSS  JOIN cap_demo_db d
WHERE  s.begin_interval_time >= (SELECT CAST(MIN(begin_interval_time) AS DATE) FROM cap_fixture_snapshot) + d.from_day;

PROMPT -- snapshots, tablespaces
INSERT INTO cap_h_snapshot (dbid, instance_number, snap_id, startup_time, begin_interval_time, end_interval_time)
SELECT root_id, instance_number, snap_id, start_t, begin_t, end_t FROM cap_demo_snap;

INSERT INTO cap_h_tbspc_space_usage (dbid, con_dbid, snap_id, tablespace_id, tablespace_size,
                                     tablespace_maxsize, tablespace_usedsize)
SELECT s.root_id, CASE WHEN u.con_dbid = u.dbid THEN s.root_id ELSE s.pdb_id END, u.snap_id, u.tablespace_id,
       CEIL(CASE WHEN u.tablespace_maxsize > 0
                 THEN LEAST(GREATEST(u.tablespace_size * m.used_f, u.tablespace_usedsize * m.used_f),
                            u.tablespace_maxsize * m.max_f)
                 ELSE GREATEST(u.tablespace_size * m.max_f, u.tablespace_usedsize * m.used_f) END),
       CEIL(u.tablespace_maxsize * m.max_f),
       CASE WHEN u.tablespace_maxsize > 0
            THEN LEAST(CEIL(u.tablespace_usedsize * m.used_f), CEIL(u.tablespace_maxsize * m.max_f))
            ELSE CEIL(u.tablespace_usedsize * m.used_f) END
FROM   cap_fixture_tbspc_usage u
JOIN   cap_demo_snap s        ON s.src_dbid = u.dbid AND s.snap_id = u.snap_id
JOIN   cap_fixture_tablespace t ON t.dbid = u.dbid AND t.con_dbid = u.con_dbid AND t.tablespace_id = u.tablespace_id
JOIN   cap_demo_ts m          ON m.db_name = s.db_name AND m.src = t.tablespace_name;

INSERT INTO cap_h_tablespace (dbid, con_dbid, ts#, tsname, contents, block_size)
SELECT d.root_id, CASE WHEN t.con_dbid = t.dbid THEN d.root_id ELSE d.pdb_id END, t.tablespace_id, m.name,
       t.contents, t.block_size
FROM   cap_fixture_tablespace t
CROSS  JOIN cap_demo_db d
JOIN   cap_demo_ts m ON m.db_name = d.db_name AND m.src = t.tablespace_name;

INSERT INTO cap_h_datafile (dbid, con_dbid, ts#, block_size)
SELECT d.root_id, CASE WHEN f.con_dbid = f.dbid THEN d.root_id ELSE d.pdb_id END, f.tablespace_id, f.block_size
FROM   cap_fixture_datafile f
CROSS  JOIN cap_demo_db d
WHERE  EXISTS (SELECT NULL FROM cap_fixture_tablespace t JOIN cap_demo_ts m ON m.src = t.tablespace_name
               WHERE  m.db_name = d.db_name AND t.dbid = f.dbid AND t.con_dbid = f.con_dbid
                 AND  t.tablespace_id = f.tablespace_id);

INSERT INTO cap_h_tbspc_live (dbid, con_dbid, tablespace_name, tablespace_size, used_space, collected_at)
SELECT d.root_id, CASE WHEN l.con_dbid = l.dbid THEN d.root_id ELSE d.pdb_id END, m.name,
       CEIL(l.ceiling_blocks * m.max_f), CEIL(l.used_blocks * m.used_f), l.collected_at - d.shift_d
FROM   cap_fixture_tbspc_live l
CROSS  JOIN cap_demo_db d
JOIN   cap_demo_ts m ON m.db_name = d.db_name AND m.src = l.tablespace_name
WHERE  d.db_name = 'ECOMPRD';
COMMIT;

PROMPT -- CPU, time model, sysstat, limits, parameters
INSERT INTO cap_h_osstat (dbid, con_dbid, instance_number, snap_id, stat_name, value)
SELECT s.root_id, s.root_id, o.instance_number, o.snap_id, o.stat_name,
       CASE o.stat_name WHEN 'BUSY_TIME' THEN o.value * s.load_f
                        WHEN 'IDLE_TIME' THEN o.value + (1 - s.load_f) * NVL(b.value, 0)
                        ELSE o.value END
FROM   cap_fixture_osstat o
JOIN   cap_demo_snap s ON s.src_dbid = o.dbid AND s.snap_id = o.snap_id
LEFT   JOIN cap_fixture_osstat b ON b.dbid = o.dbid AND b.con_dbid = o.con_dbid
       AND b.instance_number = o.instance_number AND b.snap_id = o.snap_id AND b.stat_name = 'BUSY_TIME';

INSERT INTO cap_h_con_sys_time_model (dbid, con_dbid, con_id, instance_number, snap_id, stat_name, value)
SELECT s.root_id, CASE WHEN t.con_dbid = t.dbid THEN s.root_id ELSE s.pdb_id END,
       CASE WHEN t.con_dbid = t.dbid THEN 1 ELSE 3 END, t.instance_number, t.snap_id, t.stat_name, t.value * s.load_f
FROM   cap_fixture_time_model t
JOIN   cap_demo_snap s ON s.src_dbid = t.dbid AND s.snap_id = t.snap_id;

INSERT INTO cap_h_con_sysstat (dbid, con_dbid, con_id, instance_number, snap_id, stat_name, value)
SELECT s.root_id, CASE WHEN t.con_dbid = t.dbid THEN s.root_id ELSE s.pdb_id END,
       CASE WHEN t.con_dbid = t.dbid THEN 1 ELSE 3 END, t.instance_number, t.snap_id, t.stat_name, t.value * s.load_f
FROM   cap_fixture_sysstat t
JOIN   cap_demo_snap s ON s.src_dbid = t.dbid AND s.snap_id = t.snap_id;

INSERT INTO cap_h_resource_limit (dbid, con_dbid, instance_number, snap_id, resource_name,
                                  current_utilization, max_utilization, limit_value)
SELECT s.root_id, CASE WHEN r.con_dbid = r.dbid THEN s.root_id ELSE s.pdb_id END, r.instance_number, r.snap_id,
       r.resource_name, ROUND(r.current_utilization * s.load_f), ROUND(r.max_utilization * s.load_f),
       NVL(LPAD(TO_CHAR(r.limit_value), 10), ' UNLIMITED')
FROM   cap_fixture_resource_limit r
JOIN   cap_demo_snap s ON s.src_dbid = r.dbid AND s.snap_id = r.snap_id;

INSERT INTO cap_h_parameter (dbid, con_dbid, instance_number, snap_id, parameter_name, value)
SELECT s.root_id, s.root_id, p.instance_number, p.snap_id, p.parameter_name, TO_CHAR(p.value_num)
FROM   cap_fixture_parameter p
JOIN   cap_demo_snap s ON s.src_dbid = p.dbid AND s.snap_id = p.snap_id
WHERE  s.with_mem = 'Y';

INSERT INTO cap_h_pdb_instance (dbid, con_dbid, pdb_name)
SELECT root_id, root_id, 'CDB$ROOT' FROM cap_demo_db
UNION ALL SELECT root_id, pdb_id, pdb_name FROM cap_demo_db;

INSERT INTO cap_h_database_instance (dbid, instance_number, startup_time, db_name, host_name)
SELECT DISTINCT s.root_id, s.instance_number, s.start_t, s.db_name, d.host_name
FROM   cap_demo_snap s JOIN cap_demo_db d ON d.db_name = s.db_name;
COMMIT;

PROMPT -- memory sources (ECOMPRD)
DECLARE
    -- The copy tables whose columns are the fixture table's, name for name.
    PROCEDURE copy_all(p_from VARCHAR2, p_to VARCHAR2, p_rename_from VARCHAR2 DEFAULT NULL,
                       p_rename_to VARCHAR2 DEFAULT NULL, p_extra_col VARCHAR2 DEFAULT NULL,
                       p_extra_val VARCHAR2 DEFAULT NULL) IS
        v_to VARCHAR2(4000); v_from VARCHAR2(4000);
    BEGIN
        SELECT LISTAGG(CASE WHEN f.column_name = p_rename_from THEN p_rename_to ELSE f.column_name END, ', ')
                 WITHIN GROUP (ORDER BY f.column_id),
               LISTAGG(CASE f.column_name WHEN 'DBID' THEN 's.root_id'
                                          WHEN 'CON_DBID' THEN 's.root_id'
                                          ELSE 'f.' || f.column_name END, ', ')
                 WITHIN GROUP (ORDER BY f.column_id)
        INTO   v_to, v_from
        FROM   user_tab_columns f WHERE f.table_name = p_from;
        IF p_extra_col IS NOT NULL THEN
            v_to := v_to || ', ' || p_extra_col; v_from := v_from || ', ' || p_extra_val;
        END IF;
        EXECUTE IMMEDIATE 'INSERT INTO ' || p_to || ' (' || v_to || ') SELECT ' || v_from || ' FROM ' || p_from
            || ' f JOIN cap_demo_snap s ON s.src_dbid = f.dbid AND s.snap_id = f.snap_id WHERE s.with_mem = ''Y''';
        DBMS_OUTPUT.PUT_LINE('  ' || RPAD(p_to, 32) || LPAD(SQL%ROWCOUNT, 9) || ' rows');
    END;
BEGIN
    copy_all('CAP_FIXTURE_PGASTAT', 'CAP_H_PGASTAT', 'STAT_NAME', 'NAME');
    copy_all('CAP_FIXTURE_MEM_COMP', 'CAP_H_MEM_DYNAMIC_COMP');
    copy_all('CAP_FIXTURE_WORKAREA_HSTGRM', 'CAP_H_SQL_WORKAREA_HSTGRM');
    copy_all('CAP_FIXTURE_PGA_ADVICE', 'CAP_H_PGA_TARGET_ADVICE');
    copy_all('CAP_FIXTURE_SGA_ADVICE', 'CAP_H_SGA_TARGET_ADVICE');
    copy_all('CAP_FIXTURE_CACHE_ADVICE', 'CAP_H_DB_CACHE_ADVICE');
    copy_all('CAP_FIXTURE_SHPOOL_ADVICE', 'CAP_H_SHARED_POOL_ADVICE');
    copy_all('CAP_FIXTURE_SGASTAT', 'CAP_H_SGASTAT', p_extra_col => 'CON_ID', p_extra_val => '0');
    copy_all('CAP_FIXTURE_LIBRARYCACHE', 'CAP_H_LIBRARYCACHE');
    copy_all('CAP_FIXTURE_ROWCACHE', 'CAP_H_ROWCACHE_SUMMARY');
    copy_all('CAP_FIXTURE_SYSTEM_EVENT', 'CAP_H_SYSTEM_EVENT');
    COMMIT;
END;
/

PROMPT -- targets and three days of collect log
DECLARE
    v_id NUMBER;
    v_max NUMBER;
    v_h  NUMBER;
BEGIN
    FOR d IN (SELECT * FROM cap_demo_db ORDER BY from_day, db_name) LOOP
        INSERT INTO cap_target (target_name, db_link, link_owned, enabled, connect_string, link_user, added_at)
        VALUES (d.db_name, 'CAP_' || d.db_name, 'N', 'Y', '//' || d.host_name || ':1521/' || LOWER(d.db_name),
                'C##AWRRDR', TRUNC(SYSDATE) - 90)
        RETURNING target_id INTO v_id;
        SELECT MAX(snap_id) INTO v_max FROM cap_h_snapshot WHERE dbid = d.root_id;
        INSERT INTO cap_target_dbid (dbid, target_id, last_snap_id, first_seen, last_collect)
        VALUES (d.root_id, v_id, v_max, TRUNC(SYSDATE) - 90, SYSDATE - d.shift_d - 20 / 1440);
        FOR h IN 1 .. 72 LOOP
            v_h := TRUNC(SYSDATE, 'HH24') - DATE '2000-01-01' - (72 - h) / 24;
            IF d.shift_d > 0 AND h > 6 THEN
                INSERT INTO cap_collect_log (logged_at, target_name, dbid, status, elapsed_s, message)
                VALUES (DATE '2000-01-01' + v_h + 5 / 1440, d.db_name, NULL, 'ERROR', 60,
                        'ORA-12541: TNS:no listener');
            ELSE
                INSERT INTO cap_collect_log (logged_at, target_name, dbid, status, snap_from, snap_to, n_rows, elapsed_s)
                VALUES (DATE '2000-01-01' + v_h + 5 / 1440, d.db_name, d.root_id, 'OK',
                        v_max - 72 + h, v_max - 72 + h, 2100 + MOD(h * 37, 160), 2 + MOD(h, 4));
            END IF;
        END LOOP;
    END LOOP;
    UPDATE cap_target SET added_at = TRUNC(SYSDATE) - 30 WHERE target_name = 'HRTEST';
    COMMIT;
END;
/

DECLARE
    v_n NUMBER;
BEGIN
    FOR t IN (SELECT copy_table FROM cap_repo_source ORDER BY seq) LOOP
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.copy_table INTO v_n;
        DBMS_OUTPUT.PUT_LINE('  ' || RPAD(t.copy_table, 32) || LPAD(v_n, 9) || ' rows');
    END LOOP;
END;
/
SET FEEDBACK ON
PROMPT Demo fleet loaded. Next: EXEC cap_forecast_ml.train_all, then EXEC cap_results.refresh.
