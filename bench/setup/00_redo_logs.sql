-- bench/setup/00_redo_logs.sql -- enlarge online + standby redo (CDB$ROOT, sysdba).
--
-- The author's lab DB shipped 3 x 50 MB online / 4 x 50 MB standby redo; the SOE build
-- pinned the DB on "log file switch (checkpoint incomplete)" (~19 switches/h),
-- so every OLTP phase would be redo-bound instead of CPU-bound. This replaces
-- them with 3 x &redo_mb MB online and 4 x &redo_mb MB standby groups (OMF).
-- Idempotent: skips groups that are already >= &redo_mb. Run on the PRIMARY;
-- a physical standby needs the same standby-redo change on its side.
-- Only this instance's redo thread (V$INSTANCE.THREAD#) is changed: on RAC
-- run it once per instance. A small group is switched out at most
-- c_max_switches times; when it is still not INACTIVE (archiving stuck,
-- checkpoint behind), the script stops with an error instead of looping.
SET APPINFO OFF
SET APPINFO "AWRCAP/bench/setup/00_redo_logs.sql"
SET SERVEROUTPUT ON VERIFY OFF FEEDBACK OFF
DECLARE
    want_mb   CONSTANT NUMBER := &redo_mb;
    c_max_switches CONSTANT PLS_INTEGER := 30;
    v_thread  NUMBER;
    n_small   NUMBER;
    n_switch  PLS_INTEGER;
    v_status  VARCHAR2(16);
    PROCEDURE say(p VARCHAR2) IS BEGIN DBMS_OUTPUT.PUT_LINE(p); END;
BEGIN
    SELECT thread# INTO v_thread FROM v$instance;
    say('redo thread ' || v_thread);
    -- online redo -----------------------------------------------------------
    SELECT COUNT(*) INTO n_small FROM v$log
    WHERE  thread# = v_thread AND bytes < want_mb * 1024 * 1024;
    IF n_small = 0 THEN
        say('online redo already >= ' || want_mb || ' MB, nothing to do');
    ELSE
        FOR i IN 1 .. 3 LOOP
            EXECUTE IMMEDIATE 'ALTER DATABASE ADD LOGFILE THREAD ' || v_thread || ' SIZE ' || want_mb || 'M';
        END LOOP;
        say('added 3 x ' || want_mb || ' MB online groups to thread ' || v_thread);
        -- cycle the small groups out and drop them once they are INACTIVE
        FOR r IN (SELECT group# FROM v$log
                  WHERE  thread# = v_thread AND bytes < want_mb * 1024 * 1024 ORDER BY group#) LOOP
            n_switch := 0;
            LOOP
                SELECT status INTO v_status FROM v$log WHERE group# = r.group#;
                EXIT WHEN v_status IN ('INACTIVE', 'UNUSED');
                IF n_switch >= c_max_switches THEN
                    RAISE_APPLICATION_ERROR(-20001, 'online group ' || r.group# || ' is still ' || v_status
                        || ' after ' || c_max_switches || ' log switches: check archiving (V$ARCHIVE_DEST)'
                        || ' and drop it by hand later. The groups above it are left as they are.');
                END IF;
                EXECUTE IMMEDIATE 'ALTER SYSTEM SWITCH LOGFILE';
                EXECUTE IMMEDIATE 'ALTER SYSTEM CHECKPOINT';
                DBMS_SESSION.SLEEP(2);
                n_switch := n_switch + 1;
            END LOOP;
            EXECUTE IMMEDIATE 'ALTER DATABASE DROP LOGFILE GROUP ' || r.group#;
            say('dropped online group ' || r.group#);
        END LOOP;
    END IF;
    -- standby redo ----------------------------------------------------------
    FOR r IN (SELECT group# FROM v$standby_log
              WHERE thread# IN (0, v_thread) AND bytes < want_mb * 1024 * 1024
                AND status = 'UNASSIGNED') LOOP
        EXECUTE IMMEDIATE 'ALTER DATABASE DROP STANDBY LOGFILE GROUP ' || r.group#;
        say('dropped standby group ' || r.group#);
    END LOOP;
    SELECT COUNT(*) INTO n_small FROM v$standby_log
    WHERE  thread# IN (0, v_thread) AND bytes >= want_mb * 1024 * 1024;
    FOR i IN n_small + 1 .. 4 LOOP
        EXECUTE IMMEDIATE 'ALTER DATABASE ADD STANDBY LOGFILE THREAD ' || v_thread || ' SIZE ' || want_mb || 'M';
    END LOOP;
    say('standby redo, thread ' || v_thread || ': 4 x ' || want_mb || ' MB');
END;
/
SET FEEDBACK ON
SELECT thread#, group#, bytes/1048576 mb, status FROM v$log ORDER BY 1, 2;
SELECT thread#, group#, bytes/1048576 mb, status FROM v$standby_log ORDER BY 1, 2;
