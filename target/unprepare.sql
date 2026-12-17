--
-- target/unprepare.sql -- drop the reader target/prepare.sql created.
-- =====================================================================
-- The undo of target/prepare.sql. Run as SYSDBA where prepare.sql ran
-- (CDB$ROOT or a non-CDB), from the repo root:
--
--   sqlplus / as sysdba
--   SQL> DEFINE reader = C##AWRRDR      -- required: no default for a DROP
--   SQL> @target/unprepare.sql
--
-- It drops the reader only when it looks like one prepare.sql made: not an
-- Oracle-maintained account, no object of its own in any container, no role
-- and no system privilege other than CREATE SESSION. Anything else stops it
-- before the DROP. A plain DROP USER (no CASCADE) removes its grants and
-- CONTAINER_DATA with it. Every repository that reads this database through
-- the reader loses its link: run cap_repo.remove_target there first (or
-- uninstall.sql). Nothing else on the database changes.
--
SET APPINFO OFF
SET APPINFO "AWRCAP/target/unprepare.sql"
SET DEFINE '&'
SET VERIFY   OFF
SET FEEDBACK OFF
SET LINESIZE 200
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED
WHENEVER SQLERROR EXIT FAILURE

SET TERMOUT OFF
COLUMN cap_r_in NEW_VALUE reader NOPRINT
SELECT NULL AS cap_r_in FROM dual WHERE 1 = 0;
COLUMN cap_r_in CLEAR
SET TERMOUT ON

PROMPT
PROMPT ============================================================
PROMPT  AWR Capacity Forecast -- remove a target's reader
PROMPT ============================================================

DECLARE
    v_con    VARCHAR2(10)  := SYS_CONTEXT('USERENV', 'CON_ID');
    v_reader VARCHAR2(128) := UPPER(TRIM('&reader'));
    v_maint  VARCHAR2(1);
    v_n      NUMBER;
    v_what   VARCHAR2(4000);
BEGIN
    IF SYS_CONTEXT('USERENV', 'ISDBA') <> 'TRUE' THEN
        RAISE_APPLICATION_ERROR(-20001, 'Connect AS SYSDBA.');
    END IF;
    IF v_con NOT IN ('0', '1') THEN
        RAISE_APPLICATION_ERROR(-20001, 'Run this in CDB$ROOT, where target/prepare.sql ran, not in '
                                        || SYS_CONTEXT('USERENV', 'CON_NAME') || '.');
    END IF;
    IF v_reader IS NULL OR NOT REGEXP_LIKE(v_reader, '^[A-Z][A-Z0-9_$#]{0,127}$') THEN
        RAISE_APPLICATION_ERROR(-20001, 'DEFINE reader = <the reader''s name> first (a plain SQL name).');
    END IF;

    BEGIN
        SELECT oracle_maintained INTO v_maint FROM dba_users WHERE username = v_reader;
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            DBMS_OUTPUT.PUT_LINE('  reader ' || v_reader || ' does not exist here: nothing to do.');
            RETURN;
    END;
    IF v_maint = 'Y' THEN
        RAISE_APPLICATION_ERROR(-20001, v_reader || ' is an Oracle-maintained account. Nothing was changed.');
    END IF;

    EXECUTE IMMEDIATE 'SELECT COUNT(*) FROM ' || CASE WHEN v_con = '1' THEN 'cdb_objects' ELSE 'dba_objects' END
                      || ' WHERE owner = :1' INTO v_n USING v_reader;
    IF v_n > 0 THEN
        RAISE_APPLICATION_ERROR(-20001, v_reader || ' owns ' || v_n || ' object(s): not a reader'
                                        || ' target/prepare.sql made. Nothing was changed.');
    END IF;
    SELECT LISTAGG(p, ', ') WITHIN GROUP (ORDER BY p) INTO v_what
    FROM  (SELECT granted_role AS p FROM dba_role_privs WHERE grantee = v_reader
           UNION
           SELECT privilege FROM dba_sys_privs
           WHERE  grantee = v_reader AND privilege <> 'CREATE SESSION');
    IF v_what IS NOT NULL THEN
        RAISE_APPLICATION_ERROR(-20001, v_reader || ' holds ' || SUBSTR(v_what, 1, 300)
                                        || ': not a reader target/prepare.sql made. Nothing was changed.');
    END IF;

    EXECUTE IMMEDIATE 'DROP USER ' || v_reader;
    DBMS_OUTPUT.PUT_LINE('  done    DROP USER ' || v_reader);
    DBMS_OUTPUT.PUT_LINE('  A repository that still lists this database as a target fails its next'
                         || ' collect: cap_repo.remove_target there.');
END;
/

UNDEFINE reader
WHENEVER SQLERROR CONTINUE
SET FEEDBACK ON
