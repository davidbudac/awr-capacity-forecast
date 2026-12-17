--
-- test/seam_test.sql -- assertions over the production seam (repository/
-- seam.sql, installed as ddl/13 over the CAP_H_* copies).
-- =====================================================================
-- Prereqs (same schema): test/fixture_install.sql, an install with
-- deploy_mode = repository (test/seam_install.sql), test/seam_fixture.sql.
-- test/dbmint_seam_test.sh runs the four. The designed rows and their
-- closed forms are described in test/seam_fixture.sql.
--   1. Round trip: over the fixture story mapped back to AWR's shape, every
--      CAPV_ view (but CAPV_TARGET) equals the CAP_FIXTURE_ table ddl/12
--      shows for it, row for row.
--   2. SEAMCDB / SEAMNCDB: the edge cases, per view, and the daily-layer
--      numbers that depend on them (CAPD_COUNTER_DELTA,
--      CAPD_DBTIME_INTERVAL, CAPD_TBSPC_DAILY).
--   3. CAPV_TARGET over the registry and the collect log.
--   4. The session scope (CLIENT_INFO 'AWRCAP dbid=<n>', M24.11).
-- Prints PASS / FAIL per check and "RESULT: n passed, m failed"; raises
-- (exit non-zero under WHENEVER SQLERROR) when a check failed.
--
SET APPINFO OFF
SET APPINFO "AWRCAP/test/seam_test.sql"
SET DEFINE OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
SET FEEDBACK OFF VERIFY OFF LINES 200 PAGES 0
WHENEVER SQLERROR EXIT FAILURE

DECLARE
    c   CONSTANT NUMBER := 42427100;      -- SEAMCDB, its root
    p   CONSTANT NUMBER := 42427101;      -- SEAMPDB
    sd  CONSTANT NUMBER := 42427102;      -- PDB$SEED
    n   CONSTANT NUMBER := 42427200;      -- SEAMNCDB
    fx  CONSTANT NUMBER := 42424242;      -- the fixture story
    e6  CONSTANT NUMBER := 1000000;
    g_pass PLS_INTEGER := 0;
    g_fail PLS_INTEGER := 0;
    v_n    NUMBER;
    v_n2   NUMBER;
    v_num  NUMBER;
    v_num2 NUMBER;
    v_str  VARCHAR2(4000);
    v_str2 VARCHAR2(4000);
    v_day  DATE;
    v_dt   DATE;
    v_t0   DATE;
    v_a    DATE;
    v_own  VARCHAR2(128) := SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA');
    PROCEDURE pass(x VARCHAR2) IS
    BEGIN g_pass := g_pass + 1; DBMS_OUTPUT.PUT_LINE('  PASS  ' || x); END;
    PROCEDURE fail(x VARCHAR2) IS
    BEGIN g_fail := g_fail + 1; DBMS_OUTPUT.PUT_LINE('* FAIL  ' || x); END;
    PROCEDURE chk_int(label VARCHAR2, actual NUMBER, expected NUMBER) IS
    BEGIN
        IF actual = expected THEN pass(label || ' = ' || expected);
        ELSE fail(label || ' expected ' || expected || ' got ' || NVL(TO_CHAR(actual), '<null>')); END IF;
    END;
    PROCEDURE chk_close(label VARCHAR2, actual NUMBER, expected NUMBER) IS
    BEGIN
        IF ABS(actual - expected) <= 1e-9 * GREATEST(1, ABS(expected)) THEN pass(label || ' ~= ' || expected);
        ELSE fail(label || ' expected ~' || expected || ' got ' || NVL(TO_CHAR(actual), '<null>')); END IF;
    END;
    PROCEDURE chk_str(label VARCHAR2, actual VARCHAR2, expected VARCHAR2) IS
    BEGIN
        IF actual = expected OR (actual IS NULL AND expected IS NULL) THEN
            pass(label || ' = ' || NVL(expected, '<null>'));
        ELSE fail(label || ' expected ' || NVL(expected, '<null>') || ' got ' || NVL(actual, '<null>')); END IF;
    END;
    PROCEDURE chk_true(label VARCHAR2, cond BOOLEAN) IS
    BEGIN IF cond THEN pass(label); ELSE fail(label); END IF; END;
    PROCEDURE chk_date(label VARCHAR2, actual DATE, expected DATE) IS
    BEGIN
        IF actual = expected THEN pass(label || ' = ' || TO_CHAR(expected, 'YYYY-MM-DD HH24:MI'));
        ELSE fail(label || ' expected ' || TO_CHAR(expected, 'YYYY-MM-DD HH24:MI') || ' got '
                  || NVL(TO_CHAR(actual, 'YYYY-MM-DD HH24:MI'), '<null>')); END IF;
    END;
    FUNCTION cnt(p_sql VARCHAR2) RETURN NUMBER IS
        x NUMBER;
    BEGIN
        EXECUTE IMMEDIATE p_sql INTO x;
        RETURN x;
    END;
    PROCEDURE scope(p_info VARCHAR2) IS
    BEGIN
        DBMS_APPLICATION_INFO.SET_CLIENT_INFO(p_info);
    END;
    -- rt: the view equals the fixture table, row for row (MINUS both ways
    -- and the same row count; an empty fixture table proves nothing).
    PROCEDURE rt(p_view VARCHAR2, p_cols VARCHAR2, p_fix VARCHAR2, p_fix_cols VARCHAR2 := NULL,
                 p_fix_where VARCHAR2 := NULL) IS
        v_exp  VARCHAR2(4000);
        v_act  VARCHAR2(4000);
        v_ne   NUMBER;
        v_na   NUMBER;
        v_miss NUMBER;
        v_xtra NUMBER;
    BEGIN
        v_exp := 'SELECT ' || NVL(p_fix_cols, p_cols) || ' FROM ' || p_fix
              || ' WHERE dbid = ' || fx || CASE WHEN p_fix_where IS NOT NULL THEN ' AND ' || p_fix_where END;
        v_act := 'SELECT ' || p_cols || ' FROM ' || p_view || ' WHERE dbid = ' || fx;
        v_ne   := cnt('SELECT COUNT(*) FROM (' || v_exp || ')');
        v_na   := cnt('SELECT COUNT(*) FROM (' || v_act || ')');
        v_miss := cnt('SELECT COUNT(*) FROM (' || v_exp || ' MINUS ' || v_act || ')');
        v_xtra := cnt('SELECT COUNT(*) FROM (' || v_act || ' MINUS ' || v_exp || ')');
        IF v_ne > 0 AND v_ne = v_na AND v_miss = 0 AND v_xtra = 0 THEN
            pass('round trip ' || p_view || ' = ' || p_fix || ' (' || v_ne || ' rows)');
        ELSE
            fail('round trip ' || p_view || ': fixture ' || v_ne || ' rows, seam ' || v_na
                 || ', missing ' || v_miss || ', extra ' || v_xtra);
        END IF;
    EXCEPTION
        WHEN OTHERS THEN fail('round trip ' || p_view || ' raised ' || SQLERRM);
    END;
    -- tdaily: the day's CAPD_TBSPC_DAILY row of one SEAMCDB tablespace.
    PROCEDURE tdaily(p_lbl VARCHAR2, p_con NUMBER, p_name VARCHAR2, p_used NUMBER, p_lim NUMBER,
                     p_rest VARCHAR2) IS
        x_used NUMBER;
        x_lim  NUMBER;
        x_rest VARCHAR2(100);
    BEGIN
        SELECT used_bytes, limit_bytes, limit_source || '/' || block_size || '/' || n_samples
        INTO   x_used, x_lim, x_rest
        FROM   capd_tbspc_daily
        WHERE  dbid = c AND con_dbid = p_con AND tablespace_name = p_name AND day_dt = v_day;
        chk_int('CAPD_TBSPC_DAILY ' || p_lbl || ' used_bytes', x_used, p_used);
        chk_int('CAPD_TBSPC_DAILY ' || p_lbl || ' limit_bytes', x_lim, p_lim);
        chk_str('CAPD_TBSPC_DAILY ' || p_lbl || ' source / block / samples', x_rest, p_rest);
    EXCEPTION
        WHEN NO_DATA_FOUND OR TOO_MANY_ROWS THEN
            fail('CAPD_TBSPC_DAILY ' || p_lbl || ': ' || SQLERRM);
    END;
BEGIN
    scope(NULL);
    SELECT CAST(MIN(end_interval_time) AS DATE) INTO v_t0 FROM cap_h_snapshot WHERE dbid = c;
    v_day := TRUNC(v_t0);
    SELECT added_at INTO v_a FROM cap_target WHERE target_name = 'SEAMT_CDB';

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 1. round trip: the fixture story through the copies (dbid ' || fx || ')');
    -- =================================================================
    rt('capv_snapshot', 'dbid, con_dbid, instance_number, snap_id, begin_interval_time, '
                        || 'end_interval_time, startup_time', 'cap_fixture_snapshot');
    rt('capv_tbspc_usage', 'dbid, con_dbid, snap_id, tablespace_id, tablespace_size, '
                           || 'tablespace_maxsize, tablespace_usedsize', 'cap_fixture_tbspc_usage');
    rt('capv_tablespace', 'dbid, con_dbid, tablespace_id, tablespace_name, contents, block_size',
       'cap_fixture_tablespace');
    rt('capv_datafile', 'dbid, con_dbid, tablespace_id, block_size',
       '(SELECT dbid, con_dbid, tablespace_id, MAX(block_size) AS block_size FROM cap_fixture_datafile '
       || 'GROUP BY dbid, con_dbid, tablespace_id)');
    rt('capv_osstat', 'dbid, con_dbid, instance_number, snap_id, stat_name, value', 'cap_fixture_osstat');
    rt('capv_time_model', 'dbid, con_dbid, instance_number, snap_id, stat_name, value',
       'cap_fixture_time_model');
    rt('capv_container', 'dbid, con_dbid, db_name, con_name', 'cap_fixture_container');
    rt('capv_resource_limit', 'dbid, con_dbid, instance_number, snap_id, resource_name, '
                              || 'current_utilization, max_utilization, limit_value',
       'cap_fixture_resource_limit');
    -- The fixture adds 'user commits' so the daily layer's filter is
    -- exercised; the production seam copies and shows only its five names.
    rt('capv_sysstat', 'dbid, con_dbid, instance_number, snap_id, stat_name, value', 'cap_fixture_sysstat',
       p_fix_where => q'[stat_name IN ('redo size', 'physical read total IO requests', ]'
                      || q'['physical write total IO requests', 'physical read total bytes', ]'
                      || q'['physical write total bytes')]');
    rt('capv_parameter', 'dbid, con_dbid, instance_number, snap_id, parameter_name, value_num',
       'cap_fixture_parameter');
    rt('capv_asm_diskgroup', 'dbid, con_dbid, snap_id, group_name, total_mb, free_mb, usable_file_mb',
       'cap_fixture_asm_diskgroup');
    rt('capv_seg_stat', 'dbid, con_dbid, instance_number, snap_id, tablespace_id, tablespace_name, owner, '
                        || 'object_name, subobject_name, object_type, space_used_delta, space_allocated_delta',
       'cap_fixture_seg_stat');
    rt('capv_pgastat', 'dbid, con_dbid, instance_number, snap_id, stat_name, value', 'cap_fixture_pgastat');
    rt('capv_mem_comp', 'dbid, con_dbid, instance_number, snap_id, component, current_size, min_size, '
                        || 'max_size, user_specified_size, oper_count, last_oper_type, last_oper_mode, '
                        || 'last_oper_time, granule_size', 'cap_fixture_mem_comp');
    rt('capv_workarea_hstgrm', 'dbid, con_dbid, instance_number, snap_id, low_optimal_size, '
                               || 'high_optimal_size, optimal_executions, onepass_executions, '
                               || 'multipasses_executions, total_executions', 'cap_fixture_workarea_hstgrm');
    rt('capv_pga_advice', 'dbid, con_dbid, instance_number, snap_id, pga_target_for_estimate, '
                          || 'pga_target_factor, advice_status, bytes_processed, estd_time, '
                          || 'estd_extra_bytes_rw, estd_pga_cache_hit_percentage, estd_overalloc_count',
       'cap_fixture_pga_advice');
    rt('capv_sga_advice', 'dbid, con_dbid, instance_number, snap_id, sga_size, sga_size_factor, '
                          || 'estd_db_time, estd_physical_reads', 'cap_fixture_sga_advice');
    rt('capv_cache_advice', 'dbid, con_dbid, instance_number, snap_id, bpid, name, block_size, '
                            || 'advice_status, size_for_estimate, size_factor, buffers_for_estimate, '
                            || 'physical_reads, base_physical_reads, actual_physical_reads, '
                            || 'estd_physical_read_time', 'cap_fixture_cache_advice');
    rt('capv_shpool_advice', 'dbid, con_dbid, instance_number, snap_id, shared_pool_size_for_estimate, '
                             || 'shared_pool_size_factor, estd_lc_size, estd_lc_memory_objects, '
                             || 'estd_lc_time_saved, estd_lc_time_saved_factor, estd_lc_load_time, '
                             || 'estd_lc_load_time_factor, estd_lc_memory_object_hits',
       'cap_fixture_shpool_advice');
    rt('capv_sgastat', 'dbid, con_dbid, instance_number, snap_id, pool, name, bytes', 'cap_fixture_sgastat');
    rt('capv_librarycache', 'dbid, con_dbid, instance_number, snap_id, namespace, gets, gethits, pins, '
                            || 'pinhits, reloads, invalidations', 'cap_fixture_librarycache');
    rt('capv_rowcache', 'dbid, con_dbid, instance_number, snap_id, parameter, gets, getmisses',
       'cap_fixture_rowcache');
    rt('capv_system_event', 'dbid, con_dbid, instance_number, snap_id, event_name, wait_class, '
                            || 'total_waits, time_waited_micro', 'cap_fixture_system_event');
    rt('capv_tbspc_live', 'dbid, con_dbid, tablespace_name, ceiling_blocks, used_blocks, collected_at',
       'cap_fixture_tbspc_live');
    SELECT COUNT(*) INTO v_n FROM cap_h_con_sysstat WHERE dbid = fx AND stat_name = 'user commits';
    SELECT COUNT(*) INTO v_n2 FROM capv_sysstat WHERE dbid = fx AND stat_name = 'user commits';
    chk_true('CAPV_SYSSTAT drops ''user commits'' (copy ' || v_n || ' rows, seam ' || v_n2 || ')',
             v_n > 0 AND v_n2 = 0);

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 2a. time model and sysstat: CON_ rows, PDB$SEED, the SYS_ fallback');
    -- =================================================================
    SELECT COUNT(*) INTO v_n FROM capv_time_model WHERE dbid = c AND con_dbid = c;
    chk_int('SEAMCDB root time model rows (DB CPU + DB time on snapshots 1, 2, 4)', v_n, 6);
    SELECT COUNT(*) INTO v_n FROM capv_time_model WHERE dbid = c AND con_dbid = p;
    chk_int('SEAMCDB PDB time model rows', v_n, 8);
    SELECT COUNT(*) INTO v_n FROM capv_time_model WHERE dbid = c AND con_dbid NOT IN (c, p);
    chk_int('SEAMCDB PDB$SEED time model rows', v_n, 0);
    SELECT COUNT(*) INTO v_n FROM capv_time_model WHERE dbid = c AND snap_id = 3 AND con_dbid = c;
    chk_int('SEAMCDB root rows on snapshot 3 (no CON_ row: no SYS_ fallback)', v_n, 0);
    SELECT COUNT(*) INTO v_n FROM capv_time_model WHERE dbid = c AND value >= 1e6 * e6;
    chk_int('SEAMCDB rows carrying the CDB total of the SYS_ copy', v_n, 0);
    SELECT MAX(value) INTO v_num FROM capv_time_model
    WHERE  dbid = c AND con_dbid = c AND snap_id = 4 AND stat_name = 'DB CPU';
    chk_int('SEAMCDB root DB CPU on snapshot 4 (us)', v_num, 31600 * e6);
    SELECT COUNT(*) INTO v_n FROM capv_sysstat WHERE dbid = c AND con_dbid = c;
    chk_int('SEAMCDB root redo rows (snapshots 1, 2, 4)', v_n, 3);
    SELECT COUNT(*) INTO v_n FROM capv_sysstat WHERE dbid = c AND con_dbid = p;
    chk_int('SEAMCDB PDB redo rows', v_n, 4);
    SELECT COUNT(*) INTO v_n FROM capv_sysstat WHERE dbid = c AND (con_dbid = sd OR value >= 1e13);
    chk_int('SEAMCDB seed or SYS_ total redo rows', v_n, 0);
    SELECT COUNT(*), MIN(con_dbid), MAX(con_dbid) INTO v_n, v_num, v_num2 FROM capv_time_model WHERE dbid = n;
    chk_int('SEAMNCDB time model rows (fallback to SYS_: 3 names x 3 snapshots)', v_n, 9);
    chk_str('SEAMNCDB time model con_dbid (min / max)', v_num || '/' || v_num2, n || '/' || n);
    SELECT MAX(value) INTO v_num FROM capv_time_model WHERE dbid = n AND snap_id = 2 AND stat_name = 'DB CPU';
    chk_int('SEAMNCDB DB CPU on snapshot 2 (us)', v_num, 7200 * e6);
    SELECT COUNT(*) INTO v_n FROM capv_sysstat WHERE dbid = n AND con_dbid = n AND stat_name = 'redo size';
    chk_int('SEAMNCDB redo rows (fallback)', v_n, 3);

    -- Downstream: a missing CON_ snapshot lengthens one interval.
    scope('AWRCAP dbid=' || c);
    SELECT COUNT(*), MAX(CASE WHEN snap_id = 4 THEN ivl_sec END),
           MAX(CASE WHEN snap_id = 4 THEN delta END)
    INTO   v_n, v_num, v_num2
    FROM   capd_counter_delta
    WHERE  dbid = c AND con_dbid = c AND source = 'TIME_MODEL' AND stat_name = 'DB CPU'
      AND  is_restart = 'N';
    chk_int('SEAMCDB root DB CPU intervals', v_n, 2);
    chk_int('SEAMCDB root interval ending on snapshot 4: ivl_sec', v_num, 7200);
    chk_int('SEAMCDB root interval ending on snapshot 4: DB CPU delta (us)', v_num2, 14400 * e6);
    SELECT COUNT(*), MIN(ivl_cpu_pct), MAX(ivl_cpu_pct), MIN(cpu_count), MAX(cpu_count)
    INTO   v_n, v_num, v_num2, v_str, v_str2
    FROM   capd_dbtime_interval WHERE dbid = c AND con_dbid = c;
    chk_int('SEAMCDB root DB time intervals', v_n, 2);
    chk_close('SEAMCDB root ivl_cpu_pct min (7200 s / 16 CPUs x 3600 s)', v_num, 12.5);
    chk_close('SEAMCDB root ivl_cpu_pct max (14400 s / 16 CPUs x 7200 s)', v_num2, 12.5);
    chk_str('SEAMCDB root cpu_count (from '' 16'')', v_str || '/' || v_str2, '16/16');

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 2b. parameters: a PDB with its own cpu_count');
    -- =================================================================
    scope(NULL);
    SELECT COUNT(*) INTO v_n FROM capv_parameter WHERE dbid = c;
    chk_int('SEAMCDB parameter rows (root 4 names + PDB cpu_count, 4 snapshots)', v_n, 20);
    SELECT COUNT(*), MIN(value_num), MAX(value_num) INTO v_n, v_num, v_num2
    FROM   capv_parameter WHERE dbid = c AND con_dbid = p AND parameter_name = 'cpu_count';
    chk_int('SEAMPDB cpu_count rows', v_n, 4);
    chk_str('SEAMPDB cpu_count value (min / max)', v_num || '/' || v_num2, '2/2');
    SELECT COUNT(*) INTO v_n FROM capv_parameter
    WHERE  dbid = c AND ((con_dbid = p AND parameter_name <> 'cpu_count') OR parameter_name = 'open_cursors');
    chk_int('SEAMCDB PDB sga_target and open_cursors rows', v_n, 0);
    SELECT MIN(value_num) INTO v_num FROM capv_parameter
    WHERE  dbid = c AND con_dbid = c AND parameter_name = 'cpu_count';
    chk_int('SEAMCDB root cpu_count', v_num, 16);
    scope('AWRCAP dbid=' || c);
    SELECT COUNT(*), MIN(ivl_cpu_pct), MAX(ivl_cpu_pct), MIN(cpu_ceiling), MAX(cpu_count)
    INTO   v_n, v_num, v_num2, v_str, v_str2
    FROM   capd_dbtime_interval WHERE dbid = c AND con_dbid = p;
    chk_int('SEAMPDB DB time intervals', v_n, 3);
    chk_close('SEAMPDB ivl_cpu_pct min (3600 s / its 2 CPUs x 3600 s)', v_num, 50);
    chk_close('SEAMPDB ivl_cpu_pct max', v_num2, 50);
    chk_str('SEAMPDB cpu_ceiling / cpu_count', v_str || '/' || v_str2, '2/2');
    SELECT COUNT(*) INTO v_n FROM capd_dbtime_interval WHERE dbid = c AND con_dbid NOT IN (c, p);
    chk_int('SEAMCDB PDB$SEED DB time intervals', v_n, 0);
    scope('AWRCAP dbid=' || n);
    SELECT COUNT(*), MIN(ivl_cpu_pct), MAX(ivl_cpu_pct), MAX(cpu_count)
    INTO   v_n, v_num, v_num2, v_str
    FROM   capd_dbtime_interval WHERE dbid = n AND con_dbid = n;
    chk_int('SEAMNCDB DB time intervals', v_n, 2);
    chk_close('SEAMNCDB ivl_cpu_pct min (3600 s / 4 CPUs x 3600 s)', v_num, 25);
    chk_close('SEAMNCDB ivl_cpu_pct max', v_num2, 25);
    chk_str('SEAMNCDB cpu_count', v_str, '4');
    scope(NULL);

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 2c. resource limits, OSSTAT, PGA / SGA / memory / event filters');
    -- =================================================================
    SELECT COUNT(*),
           COUNT(CASE WHEN resource_name = 'processes' AND limit_value = 300 THEN 1 END),
           COUNT(CASE WHEN resource_name = 'sessions'  AND limit_value IS NULL THEN 1 END)
    INTO   v_n, v_num, v_num2
    FROM   capv_resource_limit WHERE dbid = c;
    chk_int('SEAMCDB resource limit rows (processes + sessions)', v_n, 8);
    chk_int('SEAMCDB processes limit ''       300'' read as 300', v_num, 4);
    chk_int('SEAMCDB sessions limit ''UNLIMITED'' read as NULL', v_num2, 4);
    SELECT MIN(limit_value) INTO v_num FROM capv_resource_limit WHERE dbid = n;
    chk_int('SEAMNCDB processes limit', v_num, 150);
    SELECT COUNT(*), COUNT(CASE WHEN stat_name = 'LOAD' THEN 1 END) INTO v_n, v_n2
    FROM   capv_osstat WHERE dbid = c;
    chk_int('SEAMCDB OSSTAT rows (4 names x 4 snapshots)', v_n, 16);
    chk_int('SEAMCDB OSSTAT LOAD rows', v_n2, 0);
    SELECT COUNT(*), SUM(value) INTO v_n, v_num FROM capv_pgastat WHERE dbid = c;
    chk_int('SEAMCDB PGASTAT rows (no PDB row, no unread name)', v_n, 4);
    chk_int('SEAMCDB PGASTAT total PGA allocated, sum', v_num, 10 * 1e8);
    SELECT COUNT(*), COUNT(CASE WHEN con_dbid = c THEN 1 END), COUNT(CASE WHEN con_dbid = sd THEN 1 END)
    INTO   v_n, v_num, v_num2
    FROM   capv_sgastat WHERE dbid = c;
    chk_int('SEAMCDB SGASTAT rows (free memory, root and PDB)', v_n, 8);
    chk_int('SEAMCDB SGASTAT root rows', v_num, 4);
    chk_int('SEAMCDB SGASTAT PDB$SEED rows', v_num2, 0);
    SELECT COUNT(*), MAX(con_dbid) INTO v_n, v_num FROM capv_mem_comp WHERE dbid = c;
    chk_int('SEAMCDB MEM_COMP rows (no PDB row)', v_n, 4);
    chk_int('SEAMCDB MEM_COMP con_dbid', v_num, c);
    SELECT COUNT(*), MAX(event_name) INTO v_n, v_str FROM capv_system_event WHERE dbid = c;
    chk_int('SEAMCDB SYSTEM_EVENT rows (memory events only)', v_n, 4);
    chk_str('SEAMCDB SYSTEM_EVENT event', v_str, 'free buffer waits');

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 2d. containers and snapshots');
    -- =================================================================
    SELECT COUNT(*), MAX(CASE WHEN con_dbid = c THEN con_name END),
           MAX(CASE WHEN con_dbid = p THEN con_name END)
    INTO   v_n, v_str, v_str2
    FROM   capv_container WHERE dbid = c;
    chk_int('SEAMCDB containers (root, PDB, seed)', v_n, 3);
    chk_str('SEAMCDB root name', v_str, 'CDB$ROOT');
    chk_str('SEAMCDB PDB name', v_str2, 'SEAMPDB');
    SELECT MIN(db_name) || '/' || MAX(db_name) INTO v_str FROM capv_container WHERE dbid = c;
    chk_str('SEAMCDB db_name on every container', v_str, 'SEAMCDB/SEAMCDB');
    SELECT COUNT(*), MAX(con_dbid), MAX(db_name), MAX(con_name) INTO v_n, v_num, v_str, v_str2
    FROM   capv_container WHERE dbid = n;
    chk_int('SEAMNCDB containers', v_n, 1);
    chk_int('SEAMNCDB con_dbid', v_num, n);
    chk_str('SEAMNCDB db_name', v_str, 'SEAMNCDB');
    chk_str('SEAMNCDB con_name', v_str2, NULL);
    SELECT COUNT(*), COUNT(CASE WHEN con_dbid = dbid THEN 1 END) INTO v_n, v_n2
    FROM   capv_snapshot WHERE dbid IN (c, n);
    chk_int('SEAMCDB + SEAMNCDB snapshots', v_n, 7);
    chk_int('snapshots with con_dbid = dbid', v_n2, 7);

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 2e. tablespaces: block size, TS# per container, a name on two TS#');
    -- =================================================================
    SELECT COUNT(*) INTO v_n FROM capv_tablespace WHERE dbid = c;
    chk_int('SEAMCDB tablespace rows', v_n, 6);
    SELECT COUNT(*) INTO v_n FROM capv_datafile WHERE dbid = c;
    chk_int('SEAMCDB datafile rows (one per TS#, none for the root SYSTEM)', v_n, 5);
    SELECT MAX(block_size) INTO v_num FROM capv_datafile WHERE dbid = c AND con_dbid = c AND tablespace_id = 5;
    chk_int('SEAMCDB USERS16K datafile block size', v_num, 16384);
    scope('AWRCAP dbid=' || c);
    SELECT COUNT(*) INTO v_n FROM capd_tbspc_daily WHERE dbid = c AND day_dt = v_day;
    chk_int('SEAMCDB daily tablespace rows (UNDO aside, one per name and container)', v_n, 4);
    tdaily('root SYSTEM (block size from TABLESPACE)', c, 'SYSTEM',
           1040 * 8192, 12800 * 8192, 'ALLOCATED/8192/4');
    tdaily('PDB SYSTEM (TS# 0 again)', p, 'SYSTEM', 2004 * 8192, 25600 * 8192, 'ALLOCATED/8192/4');
    tdaily('root USERS16K (block size from DATAFILE)', c, 'USERS16K',
           104 * 16384, 2000 * 16384, 'AUTOEXTEND/16384/4');
    tdaily('PDB STAGE (TS# 6, then 7: the last sample)', p, 'STAGE',
           60 * 8192, 1280 * 8192, 'AUTOEXTEND/8192/4');
    scope(NULL);

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 2f. ASM: a reused group number, a group without a name');
    -- =================================================================
    SELECT COUNT(*), COUNT(CASE WHEN group_name = 'DATA' THEN 1 END),
           COUNT(CASE WHEN group_name = 'GROUP_2' THEN 1 END)
    INTO   v_n, v_num, v_num2
    FROM   capv_asm_diskgroup WHERE dbid = c;
    chk_int('SEAMCDB ASM rows (no fan-out, group 3 unnamed)', v_n, 8);
    chk_int('SEAMCDB ASM DATA rows', v_num, 4);
    chk_int('SEAMCDB ASM GROUP_2 rows (FRA and RECO on one number)', v_num2, 4);
    SELECT MAX(free_mb) INTO v_num FROM capv_asm_diskgroup WHERE dbid = c AND group_name = 'GROUP_2' AND snap_id = 4;
    chk_int('SEAMCDB ASM GROUP_2 free_mb on snapshot 4', v_num, 104);

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 2g. segment names per container, the live copy (kind L)');
    -- =================================================================
    SELECT COUNT(*), MAX(CASE WHEN con_dbid = p THEN object_name || '@' || tablespace_name END),
           MAX(CASE WHEN con_dbid = c THEN object_name || '@' || tablespace_name END)
    INTO   v_n, v_str, v_str2
    FROM   capv_seg_stat WHERE dbid = c;
    chk_int('SEAMCDB segment rows (obj# 101 twice, obj# 999 unnamed)', v_n, 2);
    chk_str('SEAMCDB PDB segment', v_str, 'STAGE_T@STAGE');
    chk_str('SEAMCDB root segment', v_str2, 'ROOTOBJ@SYSTEM');
    SELECT COUNT(*), MAX(con_dbid), MAX(ceiling_blocks), MAX(used_blocks), MAX(collected_at)
    INTO   v_n, v_num, v_num2, v_str, v_dt
    FROM   capv_tbspc_live WHERE dbid = c AND tablespace_name = 'STAGE';
    chk_int('CAPV_TBSPC_LIVE STAGE rows', v_n, 1);
    chk_int('CAPV_TBSPC_LIVE STAGE con_dbid', v_num, p);
    chk_int('CAPV_TBSPC_LIVE STAGE ceiling_blocks (tablespace_size)', v_num2, 5000);
    chk_str('CAPV_TBSPC_LIVE STAGE used_blocks (used_space)', v_str, '60');
    chk_date('CAPV_TBSPC_LIVE STAGE collected_at', v_dt, v_t0 + 4 / 24);

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 3. CAPV_TARGET: the registry and the collect log');
    -- =================================================================
    SELECT COUNT(*) INTO v_n FROM capv_target WHERE target_name LIKE 'SEAMT!_%' ESCAPE '!';
    chk_int('SEAMT_ target rows', v_n, 4);
    FOR r IN (SELECT * FROM capv_target WHERE target_name = 'SEAMT_CDB') LOOP
        chk_int('SEAMT_CDB dbid', r.dbid, c);
        chk_str('SEAMT_CDB feed / link / address / enabled',
                r.feed || ' ' || r.db_link || ' ' || r.address || ' ' || r.enabled,
                'LINK CAP_SEAMT_CDB //seam/seamt_cdb Y');
        chk_str('SEAMT_CDB host (the newest startup''s)', r.host_name, 'seam-host-b');
        chk_int('SEAMT_CDB collected_snap_id', r.collected_snap_id, 4);
        chk_date('SEAMT_CDB last_ok_at (NOTHING counts)', r.last_ok_at, v_a + 4 / 24);
        chk_date('SEAMT_CDB last_error_at (a DBID-less ERROR applies)', r.last_error_at, v_a + 2 / 24);
        chk_str('SEAMT_CDB last_error', r.last_error, 'ORA-12541: TNS:no listener');
        chk_int('SEAMT_CDB n_gaps', r.n_gaps, 2);
    END LOOP;
    FOR r IN (SELECT * FROM capv_target WHERE target_name = 'SEAMT_NCDB') LOOP
        chk_str('SEAMT_NCDB enabled / host', r.enabled || ' ' || r.host_name, 'N seam-host-n');
        chk_date('SEAMT_NCDB last_ok_at', r.last_ok_at, v_a + 5 / 24);
        chk_str('SEAMT_NCDB last_error (another target''s ERROR does not apply)', r.last_error, NULL);
        chk_int('SEAMT_NCDB n_gaps', r.n_gaps, 0);
    END LOOP;
    SELECT COUNT(*), MAX(dbid), MAX(host_name) INTO v_n, v_num, v_str
    FROM   capv_target WHERE target_name = 'SEAMT_NEW';
    chk_int('SEAMT_NEW rows (no DBID yet)', v_n, 1);
    chk_str('SEAMT_NEW dbid / host', NVL(TO_CHAR(v_num), '-') || '/' || NVL(v_str, '-'), '-/-');
    SELECT MAX(host_name), MAX(collected_snap_id) INTO v_str, v_num
    FROM   capv_target WHERE target_name = 'SEAMT_FIX';
    SELECT MAX(snap_id) INTO v_num2 FROM cap_fixture_snapshot WHERE dbid = fx;
    chk_str('SEAMT_FIX host', v_str, 'fixhost');
    chk_int('SEAMT_FIX collected_snap_id', v_num, v_num2);

    -- =================================================================
    DBMS_OUTPUT.PUT_LINE('--- 4. session scope (CLIENT_INFO ''AWRCAP dbid=<n>'')');
    -- =================================================================
    scope('AWRCAP dbid=' || n);
    FOR v IN (SELECT table_name FROM all_tab_columns
              WHERE  owner = v_own AND table_name LIKE 'CAPV!_%' ESCAPE '!' AND column_name = 'DBID'
              ORDER  BY table_name) LOOP
        BEGIN
            v_n := cnt('SELECT COUNT(*) FROM ' || v.table_name || ' WHERE dbid IS NULL OR dbid <> ' || n);
            chk_int('scoped to SEAMNCDB: ' || v.table_name || ' rows of another DBID', v_n, 0);
        EXCEPTION
            WHEN OTHERS THEN fail('scoped ' || v.table_name || ' raised ' || SQLERRM);
        END;
    END LOOP;
    SELECT COUNT(*) INTO v_n FROM all_tab_columns
    WHERE  owner = v_own AND table_name LIKE 'CAPV!_%' ESCAPE '!' AND column_name = 'DBID';
    chk_int('CAPV_ views with a DBID column (every seam view but CAPV_CONTRACT)', v_n, 25);
    SELECT COUNT(*) INTO v_n FROM capv_snapshot;
    chk_int('scoped to SEAMNCDB: CAPV_SNAPSHOT rows', v_n, 3);
    SELECT COUNT(*) INTO v_n FROM capv_time_model;
    chk_int('scoped to SEAMNCDB: CAPV_TIME_MODEL rows (the fallback under scope)', v_n, 9);
    SELECT COUNT(*), MAX(target_name) INTO v_n, v_str FROM capv_target;
    chk_str('scoped to SEAMNCDB: CAPV_TARGET', v_n || ' ' || v_str, '1 SEAMT_NCDB');
    scope('AWRCAP dbid=' || c);
    SELECT COUNT(*) INTO v_n FROM capv_time_model;
    chk_int('scoped to SEAMCDB: CAPV_TIME_MODEL rows (no SYS_ row under scope)', v_n, 14);
    FOR r IN (SELECT source_name, n_rows, n_con_dbid, per_container_expected
              FROM   capv_contract
              WHERE  source_name IN ('SNAPSHOT', 'TIME_MODEL', 'SYSSTAT', 'TBSPC_USAGE', 'SEG_STAT')
              ORDER  BY source_name) LOOP
        chk_str('scoped to SEAMCDB: CAPV_CONTRACT ' || r.source_name || ' rows / containers / expected',
                r.n_rows || '/' || r.n_con_dbid || '/' || r.per_container_expected,
                CASE r.source_name WHEN 'SNAPSHOT'    THEN '4/1/N'
                                   WHEN 'TIME_MODEL'  THEN '14/2/Y'
                                   WHEN 'SYSSTAT'     THEN '7/2/Y'
                                   WHEN 'TBSPC_USAGE' THEN '20/2/Y'
                                   WHEN 'SEG_STAT'    THEN '2/2/Y' END);
    END LOOP;
    scope('AWRCAP dbid=-1');
    SELECT COUNT(*) INTO v_n FROM capv_snapshot;
    SELECT COUNT(*) INTO v_n2 FROM capv_target;
    chk_int('scoped to an unknown DBID: CAPV_SNAPSHOT + CAPV_TARGET rows', v_n + v_n2, 0);
    FOR r IN (SELECT 'AWRCAP dbid=' || n || ' ' AS info FROM dual
              UNION ALL SELECT 'awrcap dbid=' || n FROM dual
              UNION ALL SELECT 'AWRCAP dbid=' || n || 'x' FROM dual) LOOP
        scope(r.info);
        SELECT COUNT(DISTINCT dbid) INTO v_n FROM capv_snapshot;
        chk_int('CLIENT_INFO ''' || r.info || ''' is no scope: DBIDs in CAPV_SNAPSHOT', v_n, 3);
    END LOOP;
    scope(NULL);
    SELECT COUNT(DISTINCT dbid) INTO v_n FROM capv_snapshot;
    chk_int('unscoped: DBIDs in CAPV_SNAPSHOT', v_n, 3);

    DBMS_OUTPUT.PUT_LINE('RESULT: ' || g_pass || ' passed, ' || g_fail || ' failed');
    IF g_fail > 0 THEN
        RAISE_APPLICATION_ERROR(-20001, g_fail || ' seam assertion(s) failed');
    END IF;
EXCEPTION
    WHEN OTHERS THEN
        DBMS_APPLICATION_INFO.SET_CLIENT_INFO(NULL);
        IF SQLCODE <> -20001 THEN
            DBMS_OUTPUT.PUT_LINE('RESULT: ' || g_pass || ' passed, ' || (g_fail + 1)
                                 || ' failed (aborted: ' || SQLERRM || ')');
        END IF;
        RAISE;
END;
/
