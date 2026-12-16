--
-- target/prepare.sql -- make a database a TARGET of a repository.
-- =====================================================================
-- A target runs none of the suite. It only needs a read-only user the
-- repository's DB link logs in as; the repository copies the AWR views below
-- and does every calculation itself (repository/cap_repo.sql). This script
-- creates that user and changes nothing else on the database.
--
-- Run as SYSDBA in CDB$ROOT (AWR lives at the CDB level) or in a non-CDB
-- (untested: every run so far was on a 19.27 CDB):
--   sqlplus / as sysdba
--   SQL> DEFINE reader       = C##AWRRDR   -- optional; AWRRDR in a non-CDB
--   SQL> DEFINE reader_pw    = secret      -- for a new reader (or a reset), no quotes
--   SQL> DEFINE reader_reset = Y           -- optional: set an existing reader's password
--   SQL> DEFINE license_ack  = Y           -- optional, see the pack check below
--   SQL> @target/prepare.sql
--   SQL> @target/check.sql
--
-- What it does:
--   * Reads CONTROL_MANAGEMENT_PACK_ACCESS first. Without DIAGNOSTIC in it
--     the script stops before it creates anything: the repository reads this
--     database's AWR, which needs the Diagnostics Pack (Enterprise Edition).
--     DEFINE license_ack = Y goes on anyway (you hold the licence and the
--     parameter is set otherwise for a reason of your own).
--   * CREATE USER reader (a common user in CDB$ROOT). An existing user is
--     kept with its password: another repository may log in with it. The
--     grants below are re-applied. DEFINE reader_reset = Y sets the password
--     to reader_pw, which breaks every other link that uses the old one.
--   * CREATE SESSION, and SELECT on the twenty-eight DBA_HIST_* views the
--     repository copies and on CDB_TABLESPACE_USAGE_METRICS, the live
--     tablespace ceilings behind the shared-disk forecast (repository/build.py
--     checks this list against its manifest). Direct grants, nothing through
--     a role.
--   * In CDB$ROOT: CONTAINER_DATA = ALL. Without it a common user reading the
--     DBA_HIST_* views from the root sees the root's rows only (verified on
--     19.27: 1 container instead of 3), and every PDB series would be missing.
-- The password is a literal in the CREATE USER / ALTER USER statement, as
-- Oracle requires: where SYS operations are audited (AUDIT_SYS_OPERATIONS,
-- the 19c default), the audit trail can hold it.
--
SET APPINFO OFF
SET APPINFO "AWRCAP/target/prepare.sql"
SET DEFINE '&'
SET VERIFY   OFF
SET FEEDBACK OFF
SET LINESIZE 200
SET TAB      OFF
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED
WHENEVER SQLERROR EXIT FAILURE

SET TERMOUT OFF
COLUMN cap_r_in NEW_VALUE reader         NOPRINT
COLUMN cap_w_in NEW_VALUE reader_pw      NOPRINT
COLUMN cap_n_in NEW_VALUE cap_self_name  NOPRINT
COLUMN cap_x_in NEW_VALUE reader_reset   NOPRINT
COLUMN cap_l_in NEW_VALUE license_ack    NOPRINT
COLUMN cap_b_in NEW_VALUE reader_pw_bind NOPRINT
SELECT NULL AS cap_r_in, NULL AS cap_w_in, NULL AS cap_n_in,
       NULL AS cap_x_in, NULL AS cap_l_in, NULL AS cap_b_in FROM dual WHERE 1 = 0;
-- reader_pw_bind: target/self.sql passes its generated password as the
-- name of a bind variable, so the value never enters this block's text.
COLUMN cap_b_eff NEW_VALUE reader_pw_bind NOPRINT
SELECT NVL('&reader_pw_bind', 'NULL') AS cap_b_eff FROM dual;
COLUMN cap_r_in  CLEAR
COLUMN cap_w_in  CLEAR
COLUMN cap_n_in  CLEAR
COLUMN cap_x_in  CLEAR
COLUMN cap_l_in  CLEAR
COLUMN cap_b_in  CLEAR
COLUMN cap_b_eff CLEAR
SET TERMOUT ON

PROMPT
PROMPT ============================================================
PROMPT  AWR Capacity Forecast -- prepare a target
PROMPT ============================================================

DECLARE
    v_con    VARCHAR2(10)  := SYS_CONTEXT('USERENV', 'CON_ID');
    v_cdb    BOOLEAN       := v_con <> '0';
    v_reader VARCHAR2(128) := UPPER(NVL('&reader',
                                CASE WHEN SYS_CONTEXT('USERENV', 'CON_ID') = '1'
                                     THEN 'C##AWRRDR' ELSE 'AWRRDR' END));
    v_pw     VARCHAR2(200) := NVL(q'~&reader_pw~', &reader_pw_bind);
    v_reset  BOOLEAN       := NVL(UPPER(TRIM('&reader_reset')), 'N') = 'Y';
    v_exists NUMBER;
    v_pack   VARCHAR2(400);
    v_cont   VARCHAR2(30);
    v_host   VARCHAR2(200) := SYS_CONTEXT('USERENV', 'SERVER_HOST');
    v_svc    VARCHAR2(200) := SYS_CONTEXT('USERENV', 'DB_UNIQUE_NAME')
                              || CASE WHEN SYS_CONTEXT('USERENV', 'DB_DOMAIN') IS NOT NULL
                                      THEN '.' || SYS_CONTEXT('USERENV', 'DB_DOMAIN') END;
    v_gname  VARCHAR2(4000);
    v_port   VARCHAR2(10);

    TYPE t_list IS TABLE OF VARCHAR2(40);
    v_obj t_list := t_list(
        'DBA_HIST_SNAPSHOT', 'DBA_HIST_TBSPC_SPACE_USAGE', 'DBA_HIST_OSSTAT',
        'DBA_HIST_SYS_TIME_MODEL', 'DBA_HIST_CON_SYS_TIME_MODEL',
        'DBA_HIST_RESOURCE_LIMIT', 'DBA_HIST_SYSSTAT', 'DBA_HIST_CON_SYSSTAT',
        'DBA_HIST_PARAMETER', 'DBA_HIST_ASM_DISKGROUP_STAT', 'DBA_HIST_SEG_STAT',
        'DBA_HIST_TABLESPACE', 'DBA_HIST_DATAFILE', 'DBA_HIST_PDB_INSTANCE',
        'DBA_HIST_DATABASE_INSTANCE', 'DBA_HIST_ASM_DISKGROUP', 'DBA_HIST_SEG_STAT_OBJ',
        'DBA_HIST_PGASTAT',
        'DBA_HIST_MEM_DYNAMIC_COMP', 'DBA_HIST_SQL_WORKAREA_HSTGRM',
        'DBA_HIST_PGA_TARGET_ADVICE', 'DBA_HIST_SGA_TARGET_ADVICE', 'DBA_HIST_DB_CACHE_ADVICE',
        'DBA_HIST_SHARED_POOL_ADVICE', 'DBA_HIST_SGASTAT', 'DBA_HIST_LIBRARYCACHE',
        'DBA_HIST_ROWCACHE_SUMMARY', 'DBA_HIST_SYSTEM_EVENT',
        'CDB_TABLESPACE_USAGE_METRICS');

    PROCEDURE run(p_sql IN VARCHAR2, p_show IN VARCHAR2 DEFAULT NULL) IS
    BEGIN
        EXECUTE IMMEDIATE p_sql;
        DBMS_OUTPUT.PUT_LINE('  done    ' || NVL(p_show, p_sql));
    END run;
BEGIN
    IF v_cdb AND v_con <> '1' THEN
        RAISE_APPLICATION_ERROR(-20001, 'Run this in CDB$ROOT, not in '
            || SYS_CONTEXT('USERENV', 'CON_NAME') || ': AWR lives at the CDB level.');
    END IF;
    IF v_cdb AND v_reader NOT LIKE 'C##%' THEN
        RAISE_APPLICATION_ERROR(-20001, 'In CDB$ROOT the reader must be a common user'
                                        || ' with the C## prefix, not ' || v_reader);
    END IF;
    IF NOT REGEXP_LIKE(v_reader, '^[A-Z][A-Z0-9_$#]{0,127}$') THEN
        RAISE_APPLICATION_ERROR(-20001, 'reader must be a plain SQL name, not ' || v_reader);
    END IF;
    SELECT MIN(value) INTO v_pack FROM v$parameter WHERE name = 'control_management_pack_access';
    IF NVL(UPPER(v_pack), 'NONE') NOT LIKE '%DIAGNOSTIC%'
       AND NVL(UPPER(TRIM('&license_ack')), 'N') <> 'Y' THEN
        RAISE_APPLICATION_ERROR(-20001, 'CONTROL_MANAGEMENT_PACK_ACCESS is ' || NVL(v_pack, '(unknown)')
            || ': the repository reads this database''s AWR, which needs the Diagnostics Pack.'
            || ' Nothing was changed. With the licence: enable the pack, or DEFINE license_ack = Y.');
    END IF;
    SELECT COUNT(*) INTO v_exists FROM dba_users WHERE username = v_reader;
    IF (v_exists = 0 OR v_reset) AND (v_pw IS NULL OR REGEXP_LIKE(v_pw, '["'']')) THEN
        RAISE_APPLICATION_ERROR(-20001, 'DEFINE reader_pw first (no quotes): the repository''s'
                                        || ' DB link logs in with it.');
    END IF;
    IF v_cdb THEN v_cont := ' CONTAINER=ALL'; END IF;

    DBMS_OUTPUT.PUT_LINE('  reader     = ' || v_reader);
    DBMS_OUTPUT.PUT_LINE('  container  = ' || NVL(SYS_CONTEXT('USERENV', 'CON_NAME'), '(non-CDB)'));
    DBMS_OUTPUT.PUT_LINE(' ');

    IF v_exists = 0 THEN
        run('CREATE USER ' || v_reader || ' IDENTIFIED BY "' || v_pw || '"' || v_cont,
            'CREATE USER ' || v_reader || ' IDENTIFIED BY ********' || v_cont);
    ELSIF v_reset THEN
        run('ALTER USER ' || v_reader || ' IDENTIFIED BY "' || v_pw || '"',
            'ALTER USER ' || v_reader || ' IDENTIFIED BY ********  (reader_reset = Y)');
        DBMS_OUTPUT.PUT_LINE('          every repository that reads through ' || v_reader
                             || ' needs cap_repo.set_link_password now');
    ELSE
        DBMS_OUTPUT.PUT_LINE('  exists  user ' || v_reader || ': password left unchanged (another'
                             || ' repository may use it; DEFINE reader_reset = Y sets it)');
    END IF;
    run('GRANT CREATE SESSION TO ' || v_reader);
    FOR i IN 1 .. v_obj.COUNT LOOP
        run('GRANT SELECT ON SYS.' || v_obj(i) || ' TO ' || v_reader);
    END LOOP;
    IF v_cdb THEN
        run('ALTER USER ' || v_reader || ' SET CONTAINER_DATA = ALL CONTAINER = CURRENT');
    END IF;

    DBMS_OUTPUT.PUT_LINE(' ');
    IF '&cap_self_name' IS NOT NULL THEN
        DBMS_OUTPUT.PUT_LINE('  Reader ' || v_reader || ' is ready for this database''s own repository.');
        RETURN;
    END IF;
    SELECT global_name INTO v_gname FROM global_name;
    SELECT NVL(MIN(REGEXP_SUBSTR(value, '\(PORT=([0-9]+)\)', 1, 1, 'i', 1)), '1521') INTO v_port
    FROM   v$listener_network WHERE type = 'LOCAL LISTENER';
    DBMS_OUTPUT.PUT_LINE('  Reader ' || v_reader || ' is ready. Register this target on the repository');
    DBMS_OUTPUT.PUT_LINE('  (as the suite owner there). Check the address against lsnrctl status:');
    DBMS_OUTPUT.PUT_LINE('    EXEC cap_repo.add_target(''' || UPPER(SYS_CONTEXT('USERENV', 'DB_UNIQUE_NAME'))
                         || ''', ''//' || v_host || ':' || v_port || '/' || v_svc || ''', '''
                         || v_reader || ''', ''<password>'', p_global_name => ''' || v_gname || ''')');
    DBMS_OUTPUT.PUT_LINE('    EXEC cap_repo.collect');
    DBMS_OUTPUT.PUT_LINE('  The global name ' || v_gname || ' names the link only where the repository'
                         || ' runs with GLOBAL_NAMES = TRUE.');
END;
/

UNDEFINE reader_pw reader_pw_bind reader_reset license_ack
WHENEVER SQLERROR CONTINUE
SET FEEDBACK ON
