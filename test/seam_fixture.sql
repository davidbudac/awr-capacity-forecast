--
-- test/seam_fixture.sql -- AWR-shaped rows in the CAP_H_* copies of a
-- repository install, for test/seam_test.sql (the production seam,
-- repository/seam.sql installed as ddl/13, against designed data).
-- =====================================================================
-- Run in a throwaway schema after test/fixture_install.sql and an install
-- with deploy_mode = repository (test/seam_install.sql). No target, no link:
-- the rows go straight into the copies, and the targets are registered the
-- way test/repo_synth_target.sql does it (link_owned 'N', no link).
-- It refuses a schema whose seam is not the repository one, and one that
-- holds any target or copied DBID of its own (a real repository): it
-- deletes every copy row before it inserts.
--
-- Three DBIDs:
--   42424242  the fixture story (test/fixture_install.sql), mapped back to
--             what AWR holds: the CAP_FIXTURE_* tables have the seam's
--             output shape, the copies AWR's input shape. The inverse
--             mapping per source:
--               TIME_MODEL / SYSSTAT  every row into the CON_ copy (con_id 1
--                 for the root, 3 and 4 for the PDBs), a PDB$SEED row (con_id
--                 2) per snapshot, and the CDB total of every snapshot into
--                 the SYS_ copy under the root (it must never show).
--               CONTAINER             PDB_INSTANCE per named container,
--                 DATABASE_INSTANCE per startup of the spine.
--               RESOURCE_LIMIT        limit_value as AWR's right-aligned
--                 VARCHAR2(10), NULL as 'UNLIMITED'.
--               PARAMETER             value as text, plus a PDB sga_target
--                 row that must not show.
--               DATAFILE              two files per tablespace.
--               ASM_DISKGROUP         a group number per name, the name
--                 dimension apart.
--               SEG_STAT              split into SEG_STAT + SEG_STAT_OBJ
--                 (obj# = dataobj# numbered per distinct segment).
--               PGASTAT / SGASTAT / OSSTAT / SYSTEM_EVENT  plus rows the
--                 seam's filters drop (other names, a PDB row, the seed).
--               the rest          the same rows, columns renamed.
--             seam_test.sql asserts each CAPV_ view equals the fixture
--             table it stands for (ddl/12 shows those tables as they are).
--   42427100  SEAMCDB, a designed CDB: root 42427100 (con_id 1), SEAMPDB
--             42427101 (con_id 3), PDB$SEED 42427102 (con_id 2); one
--             instance, snapshots 1..4 ending 10:00..13:00 two days ago,
--             one startup (DATABASE_INSTANCE also has an older one on
--             another host).
--             * Time model, root: DB CPU 10000 / 17200 / - / 31600 s (no CON_
--               row at snapshot 3), DB time twice that. PDB: DB CPU 1000 +
--               3600 (k - 1) s, DB time + 1000 s. Seed: 5 s. The SYS_ copy
--               holds a CDB total of about 1e6 s on all four snapshots.
--               'redo size' alike: root 1 / 2 / - / 4 GB, PDB k x 0.1 GB.
--             * OSSTAT NUM_CPUS 16, NUM_CPU_CORES 8, BUSY / IDLE, and a LOAD
--               row. cpu_count ' 16' in the root, '2' in the PDB (its CPU
--               limit); the PDB's sga_target and open_cursors must not show.
--             * Resource limits: processes '       300', sessions
--               'UNLIMITED', enqueue_locks (not read).
--             * Tablespaces (8 KiB blocks unless named): root SYSTEM ts# 0
--               with no DATAFILE row (block size from TABLESPACE), used
--               1000 + 10k blocks of 12800, no autoextend; root USERS16K ts#
--               5 with no block size in TABLESPACE and two 16 KiB files,
--               used 100 + k of 640, maxsize 2000; root UNDOTBS1 ts# 2;
--               PDB SYSTEM ts# 0 (the same ts# as the root's), used 2000 + k
--               of 25600; PDB STAGE dropped and created again within the
--               day: ts# 6 on snapshots 1-2 (used 300 / 310 of 1280), ts# 7
--               on 3-4 (used 50 / 60 of 640, maxsize 1280).
--             * ASM: group 1 DATA; group 2 seen as FRA and as RECO (a
--               reused number); group 3 has no name row.
--             * SEG_STAT: obj# 101 in the root (SYS.ROOTOBJ in SYSTEM) and
--               in the PDB (APP.STAGE_T in STAGE), and obj# 999 with no name
--               row.
--             * PGASTAT, SGASTAT, MEM_DYNAMIC_COMP, SYSTEM_EVENT: a row the
--               seam keeps and a row it drops per snapshot.
--             * TBSPC_LIVE (kind L): STAGE 5000 blocks, 60 used.
--   42427200  SEAMNCDB, a designed non-CDB: no CON_ row, no PDB_INSTANCE
--             row; snapshots 1..3 ending 10:00..12:00 two days ago; SYS_
--             time model DB CPU 3600k s, DB time 7200k s, background cpu
--             time k s; 'redo size' k x 0.5 GB; NUM_CPUS 4, cpu_count 4;
--             SYSTEM ts# 0, used 500 of 1000 blocks.
-- Targets: SEAMT_FIX (42424242), SEAMT_CDB (42427100, collect log rows
-- below), SEAMT_NCDB (42427200, disabled) and SEAMT_NEW (no DBID yet).
--
SET APPINFO OFF
SET APPINFO "AWRCAP/test/seam_fixture.sql"
SET DEFINE OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
SET FEEDBACK OFF
WHENEVER SQLERROR EXIT FAILURE

-- ---- refuse anything but a throwaway repository-mode schema ----
DECLARE
    v_own  VARCHAR2(128) := SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA');
    v_m    VARCHAR2(1);
    v_n    NUMBER;
BEGIN
    SELECT MAX(oracle_maintained) INTO v_m FROM all_users WHERE username = v_own;
    IF v_m IS NULL OR v_m <> 'N' THEN
        RAISE_APPLICATION_ERROR(-20001, 'seam_fixture: ' || v_own || ' is not a test schema.');
    END IF;
    SELECT COUNT(*) INTO v_n FROM all_dependencies
    WHERE  owner = v_own AND name = 'CAPV_SNAPSHOT' AND referenced_name = 'CAP_H_SNAPSHOT';
    IF v_n = 0 THEN
        RAISE_APPLICATION_ERROR(-20002, 'seam_fixture: ' || v_own
            || ' has no repository seam. Install with deploy_mode = repository first (test/seam_install.sql).');
    END IF;
    EXECUTE IMMEDIATE q'[SELECT COUNT(*) FROM cap_target WHERE target_name NOT LIKE 'SEAMT!_%' ESCAPE '!']'
        INTO v_n;
    IF v_n > 0 THEN
        RAISE_APPLICATION_ERROR(-20003, 'seam_fixture: ' || v_own || ' has ' || v_n
            || ' target(s) of its own. This script deletes the copies: use a throwaway schema.');
    END IF;
    FOR t IN (SELECT copy_table FROM cap_repo_source) LOOP
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || t.copy_table
            || ' WHERE dbid NOT IN (42424242, 42427100, 42427200)' INTO v_n;
        IF v_n > 0 THEN
            RAISE_APPLICATION_ERROR(-20004, 'seam_fixture: ' || t.copy_table || ' holds '
                || v_n || ' row(s) of another DBID: use a throwaway schema.');
        END IF;
    END LOOP;
END;
/

-- ---- start clean: every copy, the SEAMT_ targets and their log ----
BEGIN
    FOR t IN (SELECT copy_table FROM cap_repo_source) LOOP
        EXECUTE IMMEDIATE 'DELETE FROM ' || t.copy_table;
    END LOOP;
    DELETE FROM cap_collect_log WHERE target_name LIKE 'SEAMT!_%' ESCAPE '!';
    DELETE FROM cap_target WHERE target_name LIKE 'SEAMT!_%' ESCAPE '!';
    COMMIT;
END;
/

-- =====================================================================
-- 42424242: the fixture story, mapped back to AWR's shape.
-- =====================================================================
INSERT INTO cap_h_snapshot (dbid, instance_number, snap_id, startup_time,
                            begin_interval_time, end_interval_time)
SELECT dbid, instance_number, snap_id, startup_time, begin_interval_time, end_interval_time
FROM   cap_fixture_snapshot;

INSERT INTO cap_h_tbspc_space_usage (dbid, con_dbid, snap_id, tablespace_id, tablespace_size,
                                     tablespace_maxsize, tablespace_usedsize)
SELECT dbid, con_dbid, snap_id, tablespace_id, tablespace_size, tablespace_maxsize,
       tablespace_usedsize
FROM   cap_fixture_tbspc_usage;

INSERT INTO cap_h_tablespace (dbid, con_dbid, ts#, tsname, contents, block_size)
SELECT dbid, con_dbid, tablespace_id, tablespace_name, contents, block_size
FROM   cap_fixture_tablespace;

-- Two files per tablespace: CAPV_DATAFILE takes one block size per TS#.
INSERT INTO cap_h_datafile (dbid, con_dbid, ts#, block_size)
SELECT f.dbid, f.con_dbid, f.tablespace_id, f.block_size
FROM   cap_fixture_datafile f
CROSS  JOIN (SELECT 1 AS n FROM dual UNION ALL SELECT 2 FROM dual);

INSERT INTO cap_h_osstat (dbid, con_dbid, instance_number, snap_id, stat_name, value)
SELECT dbid, con_dbid, instance_number, snap_id, stat_name, value
FROM   cap_fixture_osstat
UNION ALL
SELECT DISTINCT dbid, con_dbid, instance_number, snap_id, 'LOAD', 1.5
FROM   cap_fixture_osstat;

-- The fixture's containers by con_id: the root 1, its PDBs 3, 4, ... in
-- con_dbid order (2 is PDB$SEED in every CDB).
INSERT INTO cap_h_con_sys_time_model (dbid, con_dbid, con_id, instance_number, snap_id,
                                      stat_name, value)
SELECT t.dbid, t.con_dbid,
       CASE WHEN t.con_dbid = t.dbid THEN 1
            ELSE 2 + DENSE_RANK() OVER (PARTITION BY t.dbid ORDER BY CASE WHEN t.con_dbid = t.dbid
                                                                          THEN NULL ELSE t.con_dbid END)
       END,
       t.instance_number, t.snap_id, t.stat_name, t.value
FROM   cap_fixture_time_model t;
INSERT INTO cap_h_con_sys_time_model (dbid, con_dbid, con_id, instance_number, snap_id,
                                      stat_name, value)
SELECT DISTINCT dbid, 42424200, 2, instance_number, snap_id, 'DB CPU', 5000000
FROM   cap_fixture_time_model;
-- The CDB total under the root: the non-CDB fallback must never read it.
INSERT INTO cap_h_sys_time_model (dbid, con_dbid, instance_number, snap_id, stat_name, value)
SELECT dbid, dbid, instance_number, snap_id, stat_name, SUM(value) + 5000000
FROM   cap_fixture_time_model
GROUP  BY dbid, instance_number, snap_id, stat_name;

INSERT INTO cap_h_con_sysstat (dbid, con_dbid, con_id, instance_number, snap_id,
                               stat_name, value)
SELECT t.dbid, t.con_dbid,
       CASE WHEN t.con_dbid = t.dbid THEN 1
            ELSE 2 + DENSE_RANK() OVER (PARTITION BY t.dbid ORDER BY CASE WHEN t.con_dbid = t.dbid
                                                                          THEN NULL ELSE t.con_dbid END)
       END,
       t.instance_number, t.snap_id, t.stat_name, t.value
FROM   cap_fixture_sysstat t;
INSERT INTO cap_h_con_sysstat (dbid, con_dbid, con_id, instance_number, snap_id,
                               stat_name, value)
SELECT DISTINCT dbid, 42424200, 2, instance_number, snap_id, 'redo size', 1000
FROM   cap_fixture_sysstat;
INSERT INTO cap_h_sysstat (dbid, con_dbid, instance_number, snap_id, stat_name, value)
SELECT dbid, dbid, instance_number, snap_id, stat_name, SUM(value) + 1000
FROM   cap_fixture_sysstat
GROUP  BY dbid, instance_number, snap_id, stat_name;

INSERT INTO cap_h_pdb_instance (dbid, con_dbid, pdb_name)
SELECT dbid, con_dbid, con_name
FROM   cap_fixture_container
WHERE  con_name IS NOT NULL;

INSERT INTO cap_h_database_instance (dbid, instance_number, startup_time, db_name, host_name)
SELECT s.dbid, s.instance_number, s.startup_time,
       (SELECT MAX(c.db_name) FROM cap_fixture_container c WHERE c.dbid = s.dbid), 'fixhost'
FROM  (SELECT DISTINCT dbid, instance_number, startup_time FROM cap_fixture_snapshot) s;

-- AWR's LIMIT_VALUE is a right-aligned VARCHAR2(10), 'UNLIMITED' for none.
INSERT INTO cap_h_resource_limit (dbid, con_dbid, instance_number, snap_id, resource_name,
                                  current_utilization, max_utilization, limit_value)
SELECT dbid, con_dbid, instance_number, snap_id, resource_name,
       current_utilization, max_utilization,
       NVL(LPAD(TO_CHAR(limit_value), 10), ' UNLIMITED')
FROM   cap_fixture_resource_limit
UNION ALL
SELECT DISTINCT dbid, con_dbid, instance_number, snap_id, 'enqueue_locks', 10, 20, '      5000'
FROM   cap_fixture_resource_limit;

INSERT INTO cap_h_parameter (dbid, con_dbid, instance_number, snap_id, parameter_name, value)
SELECT dbid, con_dbid, instance_number, snap_id, parameter_name, TO_CHAR(value_num)
FROM   cap_fixture_parameter
UNION ALL
SELECT DISTINCT dbid, dbid + 1, instance_number, snap_id, 'sga_target', '1073741824'
FROM   cap_fixture_parameter;

INSERT INTO cap_h_asm_diskgroup (dbid, con_dbid, group_number, name)
SELECT dbid, con_dbid, DENSE_RANK() OVER (PARTITION BY dbid ORDER BY group_name), group_name
FROM  (SELECT DISTINCT dbid, con_dbid, group_name FROM cap_fixture_asm_diskgroup);
INSERT INTO cap_h_asm_diskgroup_stat (dbid, con_dbid, snap_id, group_number, total_mb, free_mb)
SELECT a.dbid, a.con_dbid, a.snap_id, g.group_number, a.total_mb, a.free_mb
FROM   cap_fixture_asm_diskgroup a
JOIN   cap_h_asm_diskgroup g
  ON   g.dbid = a.dbid AND g.con_dbid = a.con_dbid AND g.name = a.group_name;

INSERT INTO cap_h_seg_stat_obj (dbid, con_dbid, ts#, obj#, dataobj#, owner, object_name,
                                subobject_name, object_type, tablespace_name)
SELECT dbid, con_dbid, tablespace_id, n, n, owner, object_name, subobject_name, object_type,
       tablespace_name
FROM  (SELECT o.*,
              100 + DENSE_RANK() OVER (ORDER BY dbid, con_dbid, tablespace_id, owner, object_name,
                                                subobject_name, object_type, tablespace_name) AS n
       FROM  (SELECT DISTINCT dbid, con_dbid, tablespace_id, owner, object_name, subobject_name,
                              object_type, tablespace_name
              FROM   cap_fixture_seg_stat) o);
INSERT INTO cap_h_seg_stat (dbid, con_dbid, instance_number, snap_id, ts#, obj#, dataobj#,
                            space_used_delta, space_allocated_delta)
SELECT s.dbid, s.con_dbid, s.instance_number, s.snap_id, s.tablespace_id, o.obj#, o.dataobj#,
       s.space_used_delta, s.space_allocated_delta
FROM   cap_fixture_seg_stat s
JOIN   cap_h_seg_stat_obj o
  ON   o.dbid = s.dbid AND o.con_dbid = s.con_dbid AND o.ts# = s.tablespace_id
 AND   o.owner = s.owner AND o.object_name = s.object_name
 AND   DECODE(o.subobject_name, s.subobject_name, 1, 0) = 1
 AND   o.object_type = s.object_type AND o.tablespace_name = s.tablespace_name;

INSERT INTO cap_h_pgastat (dbid, con_dbid, instance_number, snap_id, name, value)
SELECT dbid, con_dbid, instance_number, snap_id, stat_name, value
FROM   cap_fixture_pgastat
UNION ALL
SELECT DISTINCT dbid, con_dbid, instance_number, snap_id, 'PGA memory freed back to OS', 1
FROM   cap_fixture_pgastat
UNION ALL
SELECT DISTINCT dbid, dbid + 1, instance_number, snap_id, 'total PGA allocated', 7
FROM   cap_fixture_pgastat;

INSERT INTO cap_h_mem_dynamic_comp (dbid, con_dbid, instance_number, snap_id, component,
                                    current_size, min_size, max_size, user_specified_size,
                                    oper_count, last_oper_type, last_oper_mode, last_oper_time,
                                    granule_size)
SELECT dbid, con_dbid, instance_number, snap_id, component, current_size, min_size, max_size,
       user_specified_size, oper_count, last_oper_type, last_oper_mode, last_oper_time,
       granule_size
FROM   cap_fixture_mem_comp;

INSERT INTO cap_h_sql_workarea_hstgrm (dbid, con_dbid, instance_number, snap_id,
                                       low_optimal_size, high_optimal_size, optimal_executions,
                                       onepass_executions, multipasses_executions,
                                       total_executions)
SELECT dbid, con_dbid, instance_number, snap_id, low_optimal_size, high_optimal_size,
       optimal_executions, onepass_executions, multipasses_executions, total_executions
FROM   cap_fixture_workarea_hstgrm;

INSERT INTO cap_h_pga_target_advice (dbid, con_dbid, instance_number, snap_id,
                                     pga_target_for_estimate, pga_target_factor, advice_status,
                                     bytes_processed, estd_time, estd_extra_bytes_rw,
                                     estd_pga_cache_hit_percentage, estd_overalloc_count)
SELECT dbid, con_dbid, instance_number, snap_id, pga_target_for_estimate, pga_target_factor,
       advice_status, bytes_processed, estd_time, estd_extra_bytes_rw,
       estd_pga_cache_hit_percentage, estd_overalloc_count
FROM   cap_fixture_pga_advice;

INSERT INTO cap_h_sga_target_advice (dbid, con_dbid, instance_number, snap_id, sga_size,
                                     sga_size_factor, estd_db_time, estd_physical_reads)
SELECT dbid, con_dbid, instance_number, snap_id, sga_size, sga_size_factor, estd_db_time,
       estd_physical_reads
FROM   cap_fixture_sga_advice;

INSERT INTO cap_h_db_cache_advice (dbid, con_dbid, instance_number, snap_id, bpid, name,
                                   block_size, advice_status, size_for_estimate, size_factor,
                                   buffers_for_estimate, physical_reads, base_physical_reads,
                                   actual_physical_reads, estd_physical_read_time)
SELECT dbid, con_dbid, instance_number, snap_id, bpid, name, block_size, advice_status,
       size_for_estimate, size_factor, buffers_for_estimate, physical_reads,
       base_physical_reads, actual_physical_reads, estd_physical_read_time
FROM   cap_fixture_cache_advice;

INSERT INTO cap_h_shared_pool_advice (dbid, con_dbid, instance_number, snap_id,
                                      shared_pool_size_for_estimate, shared_pool_size_factor,
                                      estd_lc_size, estd_lc_memory_objects, estd_lc_time_saved,
                                      estd_lc_time_saved_factor, estd_lc_load_time,
                                      estd_lc_load_time_factor, estd_lc_memory_object_hits)
SELECT dbid, con_dbid, instance_number, snap_id, shared_pool_size_for_estimate,
       shared_pool_size_factor, estd_lc_size, estd_lc_memory_objects, estd_lc_time_saved,
       estd_lc_time_saved_factor, estd_lc_load_time, estd_lc_load_time_factor,
       estd_lc_memory_object_hits
FROM   cap_fixture_shpool_advice;

-- con_id 0: instance wide, the only 'free memory' rows of 19.27.
INSERT INTO cap_h_sgastat (dbid, con_dbid, con_id, instance_number, snap_id, pool, name, bytes)
SELECT dbid, con_dbid, 0, instance_number, snap_id, pool, name, bytes
FROM   cap_fixture_sgastat
UNION ALL
SELECT DISTINCT dbid, 42424200, 2, instance_number, snap_id, 'shared pool', 'free memory', 9
FROM   cap_fixture_sgastat
UNION ALL
SELECT DISTINCT dbid, con_dbid, 0, instance_number, snap_id, 'shared pool', 'KGLH0', 3
FROM   cap_fixture_sgastat;

INSERT INTO cap_h_librarycache (dbid, con_dbid, instance_number, snap_id, namespace, gets,
                                gethits, pins, pinhits, reloads, invalidations)
SELECT dbid, con_dbid, instance_number, snap_id, namespace, gets, gethits, pins, pinhits,
       reloads, invalidations
FROM   cap_fixture_librarycache;

INSERT INTO cap_h_rowcache_summary (dbid, con_dbid, instance_number, snap_id, parameter, gets,
                                    getmisses)
SELECT dbid, con_dbid, instance_number, snap_id, parameter, gets, getmisses
FROM   cap_fixture_rowcache;

INSERT INTO cap_h_system_event (dbid, con_dbid, instance_number, snap_id, event_name,
                                wait_class, total_waits, time_waited_micro)
SELECT dbid, con_dbid, instance_number, snap_id, event_name, wait_class, total_waits,
       time_waited_micro
FROM   cap_fixture_system_event
UNION ALL
SELECT DISTINCT dbid, con_dbid, instance_number, snap_id, 'db file sequential read', 'User I/O',
       1, 100
FROM   cap_fixture_system_event;

INSERT INTO cap_h_tbspc_live (dbid, con_dbid, tablespace_name, tablespace_size, used_space,
                              collected_at)
SELECT dbid, con_dbid, tablespace_name, ceiling_blocks, used_blocks, collected_at
FROM   cap_fixture_tbspc_live;

COMMIT;

-- =====================================================================
-- 42427100 (SEAMCDB) and 42427200 (SEAMNCDB): the designed edge cases.
-- =====================================================================
DECLARE
    c   CONSTANT NUMBER := 42427100;      -- the CDB and its root
    p   CONSTANT NUMBER := 42427101;      -- SEAMPDB
    sd  CONSTANT NUMBER := 42427102;      -- PDB$SEED
    n   CONSTANT NUMBER := 42427200;      -- the non-CDB
    e6  CONSTANT NUMBER := 1000000;
    t0  DATE := TRUNC(SYSDATE) - 2 + 10 / 24;   -- snapshot 1 ends here
    st  TIMESTAMP := CAST(TRUNC(SYSDATE) - 3 AS TIMESTAMP);
    FUNCTION ts(p_k NUMBER) RETURN TIMESTAMP IS
    BEGIN RETURN CAST(t0 + (p_k - 1) / 24 AS TIMESTAMP); END;
    PROCEDURE snap(p_dbid NUMBER, p_k NUMBER) IS
        b TIMESTAMP := ts(p_k - 1);
        e TIMESTAMP := ts(p_k);
    BEGIN
        INSERT INTO cap_h_snapshot (dbid, instance_number, snap_id, startup_time,
                                    begin_interval_time, end_interval_time)
        VALUES (p_dbid, 1, p_k, st, b, e);
    END;
    PROCEDURE os(p_dbid NUMBER, p_k NUMBER, p_name VARCHAR2, p_val NUMBER) IS
    BEGIN
        INSERT INTO cap_h_osstat (dbid, con_dbid, instance_number, snap_id, stat_name, value)
        VALUES (p_dbid, p_dbid, 1, p_k, p_name, p_val);
    END;
    PROCEDURE ctm(p_con NUMBER, p_conid NUMBER, p_k NUMBER, p_name VARCHAR2, p_val NUMBER) IS
    BEGIN
        INSERT INTO cap_h_con_sys_time_model (dbid, con_dbid, con_id, instance_number, snap_id,
                                              stat_name, value)
        VALUES (c, p_con, p_conid, 1, p_k, p_name, p_val);
    END;
    PROCEDURE stm(p_dbid NUMBER, p_k NUMBER, p_name VARCHAR2, p_val NUMBER) IS
    BEGIN
        INSERT INTO cap_h_sys_time_model (dbid, con_dbid, instance_number, snap_id, stat_name, value)
        VALUES (p_dbid, p_dbid, 1, p_k, p_name, p_val);
    END;
    PROCEDURE css(p_con NUMBER, p_conid NUMBER, p_k NUMBER, p_val NUMBER) IS
    BEGIN
        INSERT INTO cap_h_con_sysstat (dbid, con_dbid, con_id, instance_number, snap_id,
                                       stat_name, value)
        VALUES (c, p_con, p_conid, 1, p_k, 'redo size', p_val);
    END;
    PROCEDURE sss(p_dbid NUMBER, p_k NUMBER, p_val NUMBER) IS
    BEGIN
        INSERT INTO cap_h_sysstat (dbid, con_dbid, instance_number, snap_id, stat_name, value)
        VALUES (p_dbid, p_dbid, 1, p_k, 'redo size', p_val);
    END;
    PROCEDURE prm(p_dbid NUMBER, p_con NUMBER, p_k NUMBER, p_name VARCHAR2, p_val VARCHAR2) IS
    BEGIN
        INSERT INTO cap_h_parameter (dbid, con_dbid, instance_number, snap_id, parameter_name, value)
        VALUES (p_dbid, p_con, 1, p_k, p_name, p_val);
    END;
    PROCEDURE rl(p_dbid NUMBER, p_k NUMBER, p_name VARCHAR2, p_cur NUMBER, p_max NUMBER,
                 p_lim VARCHAR2) IS
    BEGIN
        INSERT INTO cap_h_resource_limit (dbid, con_dbid, instance_number, snap_id, resource_name,
                                          current_utilization, max_utilization, limit_value)
        VALUES (p_dbid, p_dbid, 1, p_k, p_name, p_cur, p_max, p_lim);
    END;
    PROCEDURE tbs(p_dbid NUMBER, p_con NUMBER, p_ts NUMBER, p_name VARCHAR2, p_contents VARCHAR2,
                  p_bs NUMBER) IS
    BEGIN
        INSERT INTO cap_h_tablespace (dbid, con_dbid, ts#, tsname, contents, block_size)
        VALUES (p_dbid, p_con, p_ts, p_name, p_contents, p_bs);
    END;
    PROCEDURE dbf(p_con NUMBER, p_ts NUMBER, p_bs NUMBER) IS
    BEGIN
        INSERT INTO cap_h_datafile (dbid, con_dbid, ts#, block_size) VALUES (c, p_con, p_ts, p_bs);
    END;
    PROCEDURE usg(p_dbid NUMBER, p_con NUMBER, p_k NUMBER, p_ts NUMBER, p_size NUMBER,
                  p_max NUMBER, p_used NUMBER) IS
    BEGIN
        INSERT INTO cap_h_tbspc_space_usage (dbid, con_dbid, snap_id, tablespace_id,
                                             tablespace_size, tablespace_maxsize,
                                             tablespace_usedsize)
        VALUES (p_dbid, p_con, p_k, p_ts, p_size, p_max, p_used);
    END;
BEGIN
    -- ---- SEAMCDB ----
    INSERT INTO cap_h_database_instance (dbid, instance_number, startup_time, db_name, host_name)
    VALUES (c, 1, st - INTERVAL '30' DAY, 'SEAMCDB', 'seam-host-a');
    INSERT INTO cap_h_database_instance (dbid, instance_number, startup_time, db_name, host_name)
    VALUES (c, 1, st, 'SEAMCDB', 'seam-host-b');
    INSERT INTO cap_h_pdb_instance (dbid, con_dbid, pdb_name) VALUES (c, c,  'CDB$ROOT');
    INSERT INTO cap_h_pdb_instance (dbid, con_dbid, pdb_name) VALUES (c, p,  'SEAMPDB');
    INSERT INTO cap_h_pdb_instance (dbid, con_dbid, pdb_name) VALUES (c, sd, 'PDB$SEED');

    tbs(c, c, 0, 'SYSTEM',   'PERMANENT', 8192);
    tbs(c, c, 2, 'UNDOTBS1', 'UNDO',      8192);
    tbs(c, c, 5, 'USERS16K', 'PERMANENT', NULL);
    tbs(c, p, 0, 'SYSTEM',   'PERMANENT', 8192);
    tbs(c, p, 6, 'STAGE',    'PERMANENT', 8192);
    tbs(c, p, 7, 'STAGE',    'PERMANENT', 8192);
    dbf(c, 5, 16384);
    dbf(c, 5, 16384);
    dbf(c, 2, 8192);
    dbf(p, 0, 8192);
    dbf(p, 6, 8192);
    dbf(p, 7, 8192);

    INSERT INTO cap_h_asm_diskgroup (dbid, con_dbid, group_number, name) VALUES (c, c, 1, 'DATA');
    INSERT INTO cap_h_asm_diskgroup (dbid, con_dbid, group_number, name) VALUES (c, c, 2, 'FRA');
    INSERT INTO cap_h_asm_diskgroup (dbid, con_dbid, group_number, name) VALUES (c, c, 2, 'RECO');

    INSERT INTO cap_h_seg_stat_obj (dbid, con_dbid, ts#, obj#, dataobj#, owner, object_name,
                                    subobject_name, object_type, tablespace_name)
    VALUES (c, c, 0, 101, 101, 'SYS', 'ROOTOBJ', NULL, 'TABLE', 'SYSTEM');
    INSERT INTO cap_h_seg_stat_obj (dbid, con_dbid, ts#, obj#, dataobj#, owner, object_name,
                                    subobject_name, object_type, tablespace_name)
    VALUES (c, p, 6, 101, 101, 'APP', 'STAGE_T', NULL, 'TABLE', 'STAGE');
    INSERT INTO cap_h_seg_stat (dbid, con_dbid, instance_number, snap_id, ts#, obj#, dataobj#,
                                space_used_delta, space_allocated_delta)
    VALUES (c, c, 1, 4, 0, 101, 101, 1, 2);
    INSERT INTO cap_h_seg_stat (dbid, con_dbid, instance_number, snap_id, ts#, obj#, dataobj#,
                                space_used_delta, space_allocated_delta)
    VALUES (c, p, 1, 4, 6, 101, 101, 8192, 65536);
    INSERT INTO cap_h_seg_stat (dbid, con_dbid, instance_number, snap_id, ts#, obj#, dataobj#,
                                space_used_delta, space_allocated_delta)
    VALUES (c, p, 1, 4, 6, 999, 999, 3, 4);

    INSERT INTO cap_h_tbspc_live (dbid, con_dbid, tablespace_name, tablespace_size, used_space,
                                  collected_at)
    VALUES (c, p, 'STAGE', 5000, 60, t0 + 4 / 24);

    FOR k IN 1 .. 4 LOOP
        snap(c, k);
        os(c, k, 'NUM_CPUS', 16);
        os(c, k, 'NUM_CPU_CORES', 8);
        os(c, k, 'BUSY_TIME', 100000 * k);
        os(c, k, 'IDLE_TIME', 200000 * k);
        os(c, k, 'LOAD', 1.5);
        IF k <> 3 THEN
            ctm(c, 1, k, 'DB CPU',  CASE k WHEN 1 THEN 10000 WHEN 2 THEN 17200 ELSE 31600 END * e6);
            ctm(c, 1, k, 'DB time', CASE k WHEN 1 THEN 20000 WHEN 2 THEN 34400 ELSE 63200 END * e6);
            css(c, 1, k, k * 1e9);
        END IF;
        ctm(p,  3, k, 'DB CPU',  (1000 + 3600 * (k - 1)) * e6);
        ctm(p,  3, k, 'DB time', (2000 + 3600 * (k - 1)) * e6);
        ctm(sd, 2, k, 'DB CPU',  5 * e6);
        ctm(sd, 2, k, 'DB time', 5 * e6);
        stm(c, k, 'DB CPU',  (1000000 + k) * e6);
        stm(c, k, 'DB time', (2000000 + k) * e6);
        css(p,  3, k, k * 1e8);
        css(sd, 2, k, 1000);
        sss(c, k, 1e13 + k);
        prm(c, c, k, 'cpu_count',    ' 16');
        prm(c, c, k, 'processes',    '300');
        prm(c, c, k, 'sessions',     '472');
        prm(c, c, k, 'sga_target',   '4294967296');
        prm(c, c, k, 'open_cursors', '300');
        prm(c, p, k, 'cpu_count',    '2');
        prm(c, p, k, 'sga_target',   '1073741824');
        rl(c, k, 'processes',     100 + k, 150, '       300');
        rl(c, k, 'sessions',      120,     130, ' UNLIMITED');
        rl(c, k, 'enqueue_locks', 10,      20,  '      5000');
        usg(c, c, k, 0, 12800, 0,    1000 + 10 * k);
        usg(c, c, k, 2, 6400,  6400, 100);
        usg(c, c, k, 5, 640,   2000, 100 + k);
        usg(c, p, k, 0, 25600, 0,    2000 + k);
        IF k <= 2 THEN
            usg(c, p, k, 6, 1280, 0, 290 + 10 * k);
        ELSE
            usg(c, p, k, 7, 640, 1280, 20 + 10 * k);
        END IF;
        INSERT INTO cap_h_asm_diskgroup_stat (dbid, con_dbid, snap_id, group_number, total_mb, free_mb)
        VALUES (c, c, k, 1, 1000, 400);
        INSERT INTO cap_h_asm_diskgroup_stat (dbid, con_dbid, snap_id, group_number, total_mb, free_mb)
        VALUES (c, c, k, 2, 500, 100 + k);
        INSERT INTO cap_h_asm_diskgroup_stat (dbid, con_dbid, snap_id, group_number, total_mb, free_mb)
        VALUES (c, c, k, 3, 50, 5);
        INSERT INTO cap_h_pgastat (dbid, con_dbid, instance_number, snap_id, name, value)
        VALUES (c, c, 1, k, 'total PGA allocated', k * 1e8);
        INSERT INTO cap_h_pgastat (dbid, con_dbid, instance_number, snap_id, name, value)
        VALUES (c, c, 1, k, 'PGA memory freed back to OS', 1);
        INSERT INTO cap_h_pgastat (dbid, con_dbid, instance_number, snap_id, name, value)
        VALUES (c, p, 1, k, 'total PGA allocated', 7);
        INSERT INTO cap_h_sgastat (dbid, con_dbid, con_id, instance_number, snap_id, pool, name, bytes)
        VALUES (c, c, 0, 1, k, 'shared pool', 'free memory', 1e8 + k);
        INSERT INTO cap_h_sgastat (dbid, con_dbid, con_id, instance_number, snap_id, pool, name, bytes)
        VALUES (c, p, 3, 1, k, 'shared pool', 'free memory', 5e6);
        INSERT INTO cap_h_sgastat (dbid, con_dbid, con_id, instance_number, snap_id, pool, name, bytes)
        VALUES (c, sd, 2, 1, k, 'shared pool', 'free memory', 9);
        INSERT INTO cap_h_sgastat (dbid, con_dbid, con_id, instance_number, snap_id, pool, name, bytes)
        VALUES (c, c, 0, 1, k, 'shared pool', 'KGLH0', 3);
        INSERT INTO cap_h_mem_dynamic_comp (dbid, con_dbid, instance_number, snap_id, component,
                                            current_size, oper_count, granule_size)
        VALUES (c, c, 1, k, 'shared pool', 805306368, k, 16777216);
        INSERT INTO cap_h_mem_dynamic_comp (dbid, con_dbid, instance_number, snap_id, component,
                                            current_size, oper_count, granule_size)
        VALUES (c, p, 1, k, 'shared pool', 7, 7, 7);
        INSERT INTO cap_h_system_event (dbid, con_dbid, instance_number, snap_id, event_name,
                                        wait_class, total_waits, time_waited_micro)
        VALUES (c, c, 1, k, 'free buffer waits', 'Configuration', k, 1000 * k);
        INSERT INTO cap_h_system_event (dbid, con_dbid, instance_number, snap_id, event_name,
                                        wait_class, total_waits, time_waited_micro)
        VALUES (c, c, 1, k, 'db file sequential read', 'User I/O', k, 100 * k);
    END LOOP;

    -- ---- SEAMNCDB ----
    INSERT INTO cap_h_database_instance (dbid, instance_number, startup_time, db_name, host_name)
    VALUES (n, 1, st, 'SEAMNCDB', 'seam-host-n');
    tbs(n, n, 0, 'SYSTEM', 'PERMANENT', 8192);
    FOR k IN 1 .. 3 LOOP
        snap(n, k);
        os(n, k, 'NUM_CPUS', 4);
        stm(n, k, 'DB CPU',              3600 * k * e6);
        stm(n, k, 'DB time',             7200 * k * e6);
        stm(n, k, 'background cpu time', k * e6);
        sss(n, k, k * 5e8);
        prm(n, n, k, 'cpu_count', '4');
        rl(n, k, 'processes', 40, 50, '       150');
        usg(n, n, k, 0, 1000, 0, 500);
    END LOOP;
    COMMIT;
END;
/

-- =====================================================================
-- The targets, registered as test/repo_synth_target.sql does (no link).
-- SEAMT_CDB's collect log (added_at = A): an ERROR at A - 1 h (before the
-- target was added: ignored), OK at A + 1 h, an ERROR with no DBID at
-- A + 2 h (the link failed: it applies to every DBID), two GAPs at A + 3 h,
-- NOTHING at A + 4 h (it counts as a good collect). SEAMT_NCDB has an OK
-- row only.
-- =====================================================================
DECLARE
    a    DATE := TRUNC(SYSDATE) - 1 + 8 / 24;
    v_id NUMBER;
    PROCEDURE lg(p_tgt VARCHAR2, p_dbid NUMBER, p_status VARCHAR2, p_at DATE, p_msg VARCHAR2) IS
    BEGIN
        INSERT INTO cap_collect_log (logged_at, target_name, dbid, status, message)
        VALUES (p_at, p_tgt, p_dbid, p_status, p_msg);
    END;
    FUNCTION tgt(p_name VARCHAR2, p_enabled VARCHAR2) RETURN NUMBER IS
        x NUMBER;
    BEGIN
        INSERT INTO cap_target (target_name, db_link, link_owned, enabled, connect_string,
                                link_user, added_at)
        VALUES (p_name, 'CAP_' || p_name, 'N', p_enabled, '//seam/' || LOWER(p_name), 'NONE', a)
        RETURNING target_id INTO x;
        RETURN x;
    END;
BEGIN
    v_id := tgt('SEAMT_FIX', 'Y');
    INSERT INTO cap_target_dbid (dbid, target_id, last_snap_id)
    SELECT 42424242, v_id, MAX(snap_id) FROM cap_h_snapshot WHERE dbid = 42424242;
    v_id := tgt('SEAMT_CDB', 'Y');
    INSERT INTO cap_target_dbid (dbid, target_id, last_snap_id) VALUES (42427100, v_id, 4);
    v_id := tgt('SEAMT_NCDB', 'N');
    INSERT INTO cap_target_dbid (dbid, target_id, last_snap_id) VALUES (42427200, v_id, 3);
    v_id := tgt('SEAMT_NEW', 'Y');
    lg('SEAMT_CDB',  42427100, 'ERROR',   a - 1 / 24, 'before the target was added');
    lg('SEAMT_CDB',  42427100, 'OK',      a + 1 / 24, NULL);
    lg('SEAMT_CDB',  NULL,     'ERROR',   a + 2 / 24, 'ORA-12541: TNS:no listener');
    lg('SEAMT_CDB',  42427100, 'GAP',     a + 3 / 24, 'snapshots 1-0 purged before the copy');
    lg('SEAMT_CDB',  42427100, 'GAP',     a + 3 / 24, 'snapshots 2-1 purged before the copy');
    lg('SEAMT_CDB',  42427100, 'NOTHING', a + 4 / 24, NULL);
    lg('SEAMT_NCDB', 42427200, 'OK',      a + 5 / 24, NULL);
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
PROMPT Seam fixture loaded. Next: test/seam_test.sql.
SET FEEDBACK ON
