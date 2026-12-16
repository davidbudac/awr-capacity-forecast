-- =====================================================================
-- test/repo_purge_test.sql -- cap_repo's deleting writers, closed forms.
-- =====================================================================
--   @test/repo_purge_test.sql
--
-- Test-only, run by test/dbmint_repo_test.sh in a repository-mode schema
-- (as its owner, or SYSDBA with CURRENT_SCHEMA set) after it made two
-- synthetic targets with test/repo_synth_target.sql: PURGE01 (dbid
-- 3900000001) and PURGE02 (dbid 3900000002, older than PURGE01), both older
-- than every real copy in the schema. DESTRUCTIVE in its schema: it runs
-- cap_repo.purge, which deletes and commits across every database there.
-- A guard refuses before anything changes unless the purge can only touch
-- the two synthetic DBIDs: for every other DBID no fact copy row and no
-- CAP_COLLECT_LOG row may lie below the cut (plus one day).
--
-- Covers (plan 009 and U5): say never raises (a full DBMS_OUTPUT buffer),
-- purge's refusals (-1, 1.5, a BAD knob), purge(0) keeps everything, the
-- cut per database, a fact row of a snapshot AWR purged unevenly,
-- dimensions untouched, the PURGED log row; rewind (fact copies above the
-- snap_id deleted, high-water mark lowered, REWOUND row, refusals);
-- remove_target(name, dbid) (one DBID released, the target stays);
-- set_address on a synthetic target (refused) and, when the schema has a
-- target with a link of its own, at an address that does not answer (the
-- old link keeps answering). Prints RESULT: and raises ORA-20050 on a
-- failure.
--
SET APPINFO OFF
SET APPINFO "AWRCAP/test/repo_purge_test.sql"
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED
WHENEVER SQLERROR EXIT FAILURE

DECLARE
    c_d1    CONSTANT NUMBER := 3900000001;
    c_d2    CONSTANT NUMBER := 3900000002;
    g_pass  PLS_INTEGER := 0;
    g_fail  PLS_INTEGER := 0;
    v_t0    DATE := SYSDATE;
    v_n     NUMBER;
    v_n0    NUMBER;
    v_a     NUMBER;
    v_b     NUMBER;
    v_days  NUMBER;
    v_mid   DATE;
    v_txt   VARCHAR2(4000);
    v_note  VARCHAR2(4000);
    v_ok    BOOLEAN;
    v_tab   VARCHAR2(128);
    v_cols  VARCHAR2(4000);
    v_expr  VARCHAR2(4000);
    v_hwm   NUMBER;
    v_to    NUMBER;
    TYPE t_num IS TABLE OF NUMBER INDEX BY VARCHAR2(200);
    lo      t_num;
    hi      t_num;
    keep_lo t_num;
    keep_hi t_num;
    dim_n   t_num;
    below   t_num;
    above   t_num;

    PROCEDURE pass(p VARCHAR2) IS BEGIN g_pass := g_pass + 1; DBMS_OUTPUT.PUT_LINE('  PASS  ' || p); END;
    PROCEDURE fail(p VARCHAR2) IS BEGIN g_fail := g_fail + 1; DBMS_OUTPUT.PUT_LINE('* FAIL  ' || p); END;
    PROCEDURE chk_true(p VARCHAR2, b BOOLEAN) IS
    BEGIN IF NVL(b, FALSE) THEN pass(p); ELSE fail(p); END IF; END;
    PROCEDURE chk_int(p VARCHAR2, a NUMBER, e NUMBER) IS
    BEGIN chk_true(p || ' (got ' || NVL(TO_CHAR(a), 'NULL') || ', expected ' || e || ')', a = e); END;
    FUNCTION cnt(p_tab VARCHAR2, p_where VARCHAR2 DEFAULT '1 = 1') RETURN NUMBER IS
        n NUMBER;
    BEGIN
        EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || p_tab || ' WHERE ' || p_where INTO n;
        RETURN n;
    END;
    -- First snap_id the purge keeps for a DBID at cut date p_cut (its rule).
    FUNCTION cut_snap(p_dbid NUMBER, p_cut DATE) RETURN NUMBER IS
        n NUMBER;
    BEGIN
        SELECT NVL(MIN(CASE WHEN end_interval_time >= p_cut THEN snap_id END), MAX(snap_id) + 1)
        INTO   n FROM cap_h_snapshot WHERE dbid = p_dbid;
        RETURN n;
    END;
    PROCEDURE expect_20071(p_label VARCHAR2, p_sql VARCHAR2) IS
    BEGIN
        EXECUTE IMMEDIATE 'BEGIN ' || p_sql || '; END;';
        fail(p_label || ': no error');
    EXCEPTION
        WHEN OTHERS THEN chk_true(p_label || ' (got ' || SQLCODE || ')', SQLCODE = -20071);
    END;
BEGIN
    -- 1. Guard, before anything changes.
    SELECT COUNT(*) INTO v_n FROM cap_target WHERE target_name IN ('PURGE01', 'PURGE02');
    SELECT COUNT(*) INTO v_a FROM cap_target_dbid WHERE dbid IN (c_d1, c_d2);
    IF v_n <> 2 OR v_a <> 2 THEN
        RAISE_APPLICATION_ERROR(-20001, 'repo_purge_test: run test/dbmint_repo_test.sh, which makes'
                                        || ' the targets PURGE01 and PURGE02 first');
    END IF;
    SELECT MIN(CAST(end_interval_time AS DATE)) + (MAX(CAST(end_interval_time AS DATE))
           - MIN(CAST(end_interval_time AS DATE))) / 2
    INTO   v_mid FROM cap_h_snapshot WHERE dbid = c_d1;
    v_days := CEIL(SYSDATE - v_mid);
    -- A real DBID keeps every snapshot when none ended before the cut (plus
    -- a day). Its fact rows below its oldest snapshot (AWR purged those
    -- snapshots unevenly, no view reads them) go with any purge, the
    -- nightly one too: counted, not refused.
    FOR d IN (SELECT dbid FROM cap_target_dbid WHERE dbid NOT IN (c_d1, c_d2)) LOOP
        SELECT MIN(snap_id) INTO v_a FROM cap_h_snapshot WHERE dbid = d.dbid;
        IF cut_snap(d.dbid, SYSDATE - v_days + 1) <> v_a THEN
            RAISE_APPLICATION_ERROR(-20001, 'repo_purge_test: purge(' || v_days || ') would cut'
                || ' into the snapshots of DBID ' || d.dbid || ', a real copy. Use a schema whose'
                || ' real copies are all newer than the synthetic ones.');
        END IF;
        v_n := 0;
        FOR s IN (SELECT copy_table FROM cap_repo_source WHERE kind = 'F') LOOP
            v_n := v_n + cnt(s.copy_table, 'dbid = ' || d.dbid || ' AND snap_id < ' || v_a);
        END LOOP;
        v_note := v_note || 'real DBID ' || d.dbid || ' keeps every snapshot; '
                  || v_n || ' fact rows below its oldest snapshot go. ';
    END LOOP;
    SELECT COUNT(*) INTO v_n FROM cap_collect_log
    WHERE  logged_at < SYSDATE - v_days + 1 AND NVL(target_name, '-') NOT IN ('PURGE01', 'PURGE02');
    IF v_n > 0 THEN
        RAISE_APPLICATION_ERROR(-20001, 'repo_purge_test: purge(' || v_days || ') would delete '
                                        || v_n || ' CAP_COLLECT_LOG rows of other targets');
    END IF;

    -- 2. say never raises: purge(0) prints into a full 2000-byte buffer.
    DBMS_OUTPUT.DISABLE;
    DBMS_OUTPUT.ENABLE(2000);
    BEGIN
        FOR i IN 1 .. 100 LOOP DBMS_OUTPUT.PUT_LINE(RPAD('x', 100, 'x')); END LOOP;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    BEGIN
        cap_repo.purge(0);
        v_ok := TRUE;
    EXCEPTION WHEN OTHERS THEN v_ok := FALSE; v_txt := SQLERRM;
    END;
    DBMS_OUTPUT.DISABLE;
    DBMS_OUTPUT.ENABLE(NULL);
    DBMS_OUTPUT.PUT_LINE('=== repo_purge_test: purge(' || v_days || ') cuts PURGE01 at '
                         || TO_CHAR(SYSDATE - v_days, 'YYYY-MM-DD HH24:MI') || ' ===');
    IF v_note IS NOT NULL THEN DBMS_OUTPUT.PUT_LINE(v_note); END IF;
    chk_true('purge(0) with a full DBMS_OUTPUT buffer completes (say never raises)'
             || CASE WHEN NOT v_ok THEN ': ' || v_txt END, v_ok);

    -- 3. Refusals change nothing; purge(0) keeps everything.
    v_n0 := cnt('cap_h_snapshot');
    expect_20071('purge(-1) refused', 'cap_repo.purge(-1)');
    expect_20071('purge(1.5) refused', 'cap_repo.purge(1.5)');
    UPDATE cap_config SET cfg_value = 1 WHERE cfg_name = 'repo_retention_days';
    COMMIT;
    BEGIN
        SELECT MAX(status) INTO v_txt FROM cap_cfg_check WHERE knob = 'repo_retention_days';
        chk_true('repo_retention_days 1 is BAD (got ' || v_txt || ')', v_txt = 'BAD');
        expect_20071('purge with a BAD knob refused', 'cap_repo.purge');
    EXCEPTION WHEN OTHERS THEN fail('BAD knob check raised ' || SQLERRM);
    END;
    UPDATE cap_config SET cfg_value = cfg_default WHERE cfg_name = 'repo_retention_days';
    COMMIT;
    chk_int('the refusals deleted nothing', cnt('cap_h_snapshot'), v_n0);
    cap_repo.purge(0);
    chk_int('purge(0) keeps everything', cnt('cap_h_snapshot'), v_n0);

    -- 4. A fact row of a snapshot AWR purged unevenly: snap_id 1.
    v_ok := FALSE;
    FOR s IN (SELECT copy_table FROM cap_repo_source
              WHERE kind = 'F' AND copy_table <> 'CAP_H_SNAPSHOT' ORDER BY seq) LOOP
        EXIT WHEN v_ok;
        IF cnt(s.copy_table, 'dbid = ' || c_d1) > 0 THEN
            v_cols := NULL; v_expr := NULL;
            FOR c IN (SELECT column_name FROM all_tab_columns
                      WHERE owner = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')
                        AND table_name = s.copy_table ORDER BY column_id) LOOP
                v_cols := v_cols || CASE WHEN v_cols IS NOT NULL THEN ', ' END || c.column_name;
                v_expr := v_expr || CASE WHEN v_expr IS NOT NULL THEN ', ' END
                          || CASE c.column_name WHEN 'SNAP_ID' THEN '1' ELSE c.column_name END;
            END LOOP;
            BEGIN
                EXECUTE IMMEDIATE 'INSERT INTO ' || s.copy_table || ' (' || v_cols || ') SELECT '
                    || v_expr || ' FROM ' || s.copy_table || ' WHERE dbid = ' || c_d1 || ' AND ROWNUM = 1';
                v_ok := SQL%ROWCOUNT = 1;
                v_tab := s.copy_table;
                COMMIT;
            EXCEPTION WHEN DUP_VAL_ON_INDEX THEN ROLLBACK;
            END;
        END IF;
    END LOOP;
    chk_true('planted a fact row with snap_id 1 in ' || NVL(v_tab, '(none)'), v_ok);

    -- 5. Expected cut per DBID, taken before (lo) and after (hi) the call.
    FOR d IN (SELECT dbid FROM cap_target_dbid ORDER BY dbid) LOOP
        lo(d.dbid) := cut_snap(d.dbid, SYSDATE - v_days);
    END LOOP;
    FOR s IN (SELECT copy_table, kind FROM cap_repo_source WHERE kind IN ('F', 'D', 'S')) LOOP
        IF s.kind = 'F' THEN
            FOR d IN (SELECT dbid FROM cap_target_dbid) LOOP
                keep_lo(s.copy_table || '/' || d.dbid) :=
                    cnt(s.copy_table, 'dbid = ' || d.dbid || ' AND snap_id >= ' || lo(d.dbid));
            END LOOP;
        ELSE
            dim_n(s.copy_table) := cnt(s.copy_table);
        END IF;
    END LOOP;

    -- 6. The purge.
    cap_repo.purge(v_days);

    -- 7. Assertions.
    FOR d IN (SELECT dbid FROM cap_target_dbid ORDER BY dbid) LOOP
        hi(d.dbid) := cut_snap(d.dbid, SYSDATE - v_days);
    END LOOP;
    FOR s IN (SELECT copy_table, kind FROM cap_repo_source WHERE kind IN ('F', 'D', 'S') ORDER BY seq) LOOP
        IF s.kind = 'F' THEN
            FOR d IN (SELECT dbid FROM cap_target_dbid ORDER BY dbid) LOOP
                v_n := cnt(s.copy_table, 'dbid = ' || d.dbid || ' AND snap_id < ' || lo(d.dbid));
                IF v_n <> 0 THEN fail(s.copy_table || ' dbid ' || d.dbid || ': ' || v_n || ' rows below the cut');
                ELSE g_pass := g_pass + 1; END IF;
                v_n := cnt(s.copy_table, 'dbid = ' || d.dbid || ' AND snap_id >= ' || lo(d.dbid));
                IF lo(d.dbid) = hi(d.dbid) AND v_n <> keep_lo(s.copy_table || '/' || d.dbid) THEN
                    fail(s.copy_table || ' dbid ' || d.dbid || ': ' || v_n || ' rows kept, expected '
                         || keep_lo(s.copy_table || '/' || d.dbid));
                ELSE g_pass := g_pass + 1; END IF;
            END LOOP;
        ELSE
            IF cnt(s.copy_table) <> dim_n(s.copy_table) THEN
                fail(s.copy_table || ' (dimension) changed');
            ELSE g_pass := g_pass + 1; END IF;
        END IF;
    END LOOP;
    pass('every fact copy: no row below its DBID''s cut, every row from the cut on kept;'
         || ' every dimension copy unchanged (counted above)');
    chk_int('the planted snap_id 1 row is gone', cnt(NVL(v_tab, 'cap_h_snapshot'),
            'dbid = ' || c_d1 || ' AND snap_id = 1'), 0);
    SELECT MIN(snap_id) INTO v_a FROM cap_h_snapshot WHERE dbid = c_d1;
    chk_true('PURGE01 keeps its history from the cut on (first snap_id ' || v_a || ', cut '
             || lo(c_d1) || '..' || hi(c_d1) || ')', v_a BETWEEN lo(c_d1) AND hi(c_d1));
    chk_int('PURGE02 (all older than the cut) has no snapshot left', cnt('cap_h_snapshot', 'dbid = ' || c_d2), 0);
    chk_true('the cut is per database (' || lo(c_d1) || ' vs ' || lo(c_d2) || ')', lo(c_d1) <> lo(c_d2));
    FOR d IN (SELECT dbid FROM cap_target_dbid WHERE dbid NOT IN (c_d1, c_d2)) LOOP
        chk_true('real DBID ' || d.dbid || ': nothing below its cut existed, so nothing was lost',
                 lo(d.dbid) = hi(d.dbid));
    END LOOP;
    SELECT COUNT(*) INTO v_n FROM cap_collect_log
    WHERE  status = 'PURGED' AND target_name IS NULL AND logged_at >= v_t0 AND n_rows > 0;
    chk_int('one PURGED log row with deleted rows', v_n, 1);

    -- 8. rewind: PURGE01 back by 5 snapshots.
    SELECT last_snap_id INTO v_hwm FROM cap_target_dbid WHERE dbid = c_d1;
    SELECT MIN(snap_id) INTO v_to FROM (
        SELECT snap_id FROM cap_h_snapshot WHERE dbid = c_d1 AND snap_id < v_hwm
        ORDER BY snap_id DESC FETCH FIRST 5 ROWS ONLY);
    FOR s IN (SELECT copy_table, kind FROM cap_repo_source WHERE kind IN ('F', 'D', 'S')) LOOP
        IF s.kind = 'F' THEN
            below(s.copy_table) := cnt(s.copy_table, 'dbid = ' || c_d1 || ' AND snap_id <= ' || v_to);
            above(s.copy_table) := cnt(s.copy_table, 'dbid = ' || c_d1 || ' AND snap_id > ' || v_to);
        ELSE
            dim_n(s.copy_table) := cnt(s.copy_table);
        END IF;
    END LOOP;
    expect_20071('rewind to the high-water mark refused (nothing to rewind)',
                 'cap_repo.rewind(''PURGE01'', ' || c_d1 || ', ' || v_hwm || ')');
    expect_20071('rewind of a DBID of another target refused',
                 'cap_repo.rewind(''PURGE01'', ' || c_d2 || ', 1)');
    expect_20071('rewind to snap_id -1 refused', 'cap_repo.rewind(''PURGE01'', ' || c_d1 || ', -1)');
    expect_20071('rewind to snap_id 1.5 refused', 'cap_repo.rewind(''PURGE01'', ' || c_d1 || ', 1.5)');
    cap_repo.rewind('PURGE01', c_d1, v_to);
    v_ok := TRUE; v_a := 0;
    FOR s IN (SELECT copy_table, kind FROM cap_repo_source WHERE kind IN ('F', 'D', 'S')) LOOP
        IF s.kind = 'F' THEN
            v_a := v_a + above(s.copy_table);
            IF cnt(s.copy_table, 'dbid = ' || c_d1 || ' AND snap_id > ' || v_to) <> 0
               OR cnt(s.copy_table, 'dbid = ' || c_d1 || ' AND snap_id <= ' || v_to) <> below(s.copy_table) THEN
                fail('rewind: ' || s.copy_table || ' wrong'); v_ok := FALSE;
            END IF;
        ELSIF cnt(s.copy_table) <> dim_n(s.copy_table) THEN
            fail('rewind: dimension ' || s.copy_table || ' changed'); v_ok := FALSE;
        END IF;
    END LOOP;
    chk_true('rewind to ' || v_to || ': the ' || v_a || ' fact rows above it deleted, the rest and'
             || ' every dimension kept', v_ok AND v_a > 0);
    SELECT last_snap_id INTO v_n FROM cap_target_dbid WHERE dbid = c_d1;
    chk_int('rewind: high-water mark lowered', v_n, v_to);
    SELECT COUNT(*) INTO v_n FROM cap_collect_log
    WHERE  target_name = 'PURGE01' AND dbid = c_d1 AND status = 'REWOUND' AND logged_at >= v_t0
      AND  snap_from = v_to AND snap_to = v_hwm AND n_rows = v_a;
    chk_int('rewind: one REWOUND log row (from, to, rows)', v_n, 1);

    -- 9. remove_target(name, dbid): one DBID released, the target stays.
    expect_20071('remove_target of a DBID of another target refused',
                 'cap_repo.remove_target(''PURGE02'', ' || c_d1 || ')');
    v_n0 := 0;
    FOR s IN (SELECT copy_table FROM cap_repo_source) LOOP
        v_n0 := v_n0 + cnt(s.copy_table, 'dbid = ' || c_d2);
    END LOOP;
    cap_repo.remove_target('PURGE02', c_d2);
    v_n := 0;
    FOR s IN (SELECT copy_table FROM cap_repo_source) LOOP
        v_n := v_n + cnt(s.copy_table, 'dbid = ' || c_d2);
    END LOOP;
    chk_int('remove_target(PURGE02, dbid): no copy row of the DBID left (had ' || v_n0 || ')', v_n, 0);
    chk_int('remove_target(PURGE02, dbid): the DBID is no longer registered',
            cnt('cap_target_dbid', 'dbid = ' || c_d2), 0);
    chk_int('remove_target(PURGE02, dbid): the target stays',
            cnt('cap_target', 'target_name = ''PURGE02'''), 1);
    chk_int('remove_target(PURGE02, dbid): PURGE01''s copies untouched',
            cnt('cap_h_snapshot', 'dbid = ' || c_d1 || ' AND snap_id <= ' || v_to),
            below('CAP_H_SNAPSHOT'));
    SELECT COUNT(*) INTO v_n FROM cap_collect_log
    WHERE  target_name = 'PURGE02' AND dbid = c_d2 AND status = 'REMOVED' AND logged_at >= v_t0
      AND  n_rows = v_n0;
    chk_int('remove_target(PURGE02, dbid): one REMOVED log row with the DBID', v_n, 1);

    -- 10. set_address: refused for a link made outside the suite; at an
    -- address that does not answer, the old link stays and answers.
    expect_20071('set_address of a target whose link the suite did not make refused',
                 'cap_repo.set_address(''PURGE01'', ''//localhost:1521/nosuch'', ''x'')');
    FOR t IN (SELECT target_name, db_link, connect_string FROM cap_target
              WHERE  link_owned = 'Y' AND target_name NOT IN ('PURGE01', 'PURGE02')
              ORDER BY target_name) LOOP
        CONTINUE WHEN cap_repo.ping(t.target_name) IS NOT NULL;
        BEGIN
            cap_repo.set_address(t.target_name, '//localhost:1521/awrcap_no_such_service', 'x');
            fail('set_address to a dead address: no error');
        EXCEPTION
            WHEN OTHERS THEN pass('set_address to a dead address raises (' || SUBSTR(SQLERRM, 1, 60) || ')');
        END;
        SELECT COUNT(*) INTO v_n FROM cap_target
        WHERE  target_name = t.target_name AND db_link = t.db_link AND connect_string = t.connect_string;
        chk_int('set_address failed: ' || t.target_name || ' keeps its link and address', v_n, 1);
        chk_true('set_address failed: the old link ' || t.db_link || ' still answers',
                 cap_repo.ping(t.target_name) IS NULL);
        -- Closing a link opens a transaction: ping must not leave it behind
        -- (a SYSDBA session that goes on to another container stops on it).
        chk_true('ping leaves no transaction open', DBMS_TRANSACTION.LOCAL_TRANSACTION_ID IS NULL);
        SELECT COUNT(*) INTO v_n FROM all_db_links
        WHERE  owner = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AND db_link LIKE '%CAP\_' || t.target_name || '\_X%' ESCAPE '\';
        chk_int('set_address failed: no trial link left', v_n, 0);
        EXIT;
    END LOOP;

    DBMS_OUTPUT.PUT_LINE('RESULT: ' || g_pass || ' passed, ' || g_fail || ' failed');
    IF g_fail > 0 THEN
        RAISE_APPLICATION_ERROR(-20050, 'REPO PURGE TEST FAILED: ' || g_fail || ' assertion(s)');
    END IF;
END;
/
