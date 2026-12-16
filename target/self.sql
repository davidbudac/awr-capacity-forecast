--
-- target/self.sql -- make this database a target of a repository inside it.
-- =====================================================================
-- The standalone path (install.sh ROLE=standalone, quickstart.sql). The suite
-- reads this database's AWR the way a repository reads any target's: over a
-- DB link, here a loopback one. This script is the target half. Run as
-- SYSDBA in CDB$ROOT (or a non-CDB: untested), from the repo root:
--
--   SQL> DEFINE container    = PDB1          -- optional, see below
--   SQL> DEFINE reader       = C##AWRRDR     -- optional, as target/prepare.sql
--   SQL> DEFINE self_connect = //host:1521/svc  -- optional, see below
--   SQL> DEFINE owner        = AWRCAP        -- optional, the suite owner
--   SQL> DEFINE reader_reset = Y             -- optional, see below
--   SQL> @target/self.sql
--
-- It picks the container the suite lives in: the one open user PDB, or the
-- one container names (with more than one open PDB, container is required).
-- A non-CDB stays where it is. The link's address is
-- //<host>:<port>/<the root's default service>, host and port those of the
-- local listener's TCP address (localhost when it names no host or a
-- wildcard), unless self_connect gives one.
--
-- The reader: a new one gets a random password (DBMS_CRYPTO.RANDOMBYTES,
-- 28 characters, at least two upper case, lower case, digits and _#$),
-- held in the bind :cap_self_pw, never in a substitution variable. An
-- existing reader keeps its password (another repository may log in with
-- it) when the owner already has a link through it that answers
-- (cap_repo.ping). Otherwise the script stops before it changes anything and
-- names both ways out: DEFINE reader_reset = Y (a new password, which breaks
-- every other link through that reader) or another reader name. Then
-- target/prepare.sql and target/check.sql run, and the session ends in the
-- suite's container.
--
-- Leaves defined: cap_container, cap_self_name (the target name, from
-- DB_UNIQUE_NAME), cap_self_connect, cap_self_gname (the global name, for a
-- repository with GLOBAL_NAMES = TRUE) and reader (the effective name).
--
SET APPINFO OFF
SET APPINFO "AWRCAP/target/self.sql"
SET DEFINE '&'
SET VERIFY   OFF
SET FEEDBACK OFF
SET TAB      OFF
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED
WHENEVER SQLERROR EXIT FAILURE

SET TERMOUT OFF
COLUMN cap_c_in NEW_VALUE container    NOPRINT
COLUMN cap_r_in NEW_VALUE reader       NOPRINT
COLUMN cap_s_in NEW_VALUE self_connect NOPRINT
COLUMN cap_o_in NEW_VALUE owner        NOPRINT
COLUMN cap_x_in NEW_VALUE reader_reset NOPRINT
SELECT NULL AS cap_c_in, NULL AS cap_r_in, NULL AS cap_s_in, NULL AS cap_o_in, NULL AS cap_x_in
FROM   dual WHERE 1 = 0;
COLUMN cap_c_in CLEAR
COLUMN cap_r_in CLEAR
COLUMN cap_s_in CLEAR
COLUMN cap_o_in CLEAR
COLUMN cap_x_in CLEAR
SET TERMOUT ON

PROMPT
PROMPT ============================================================
PROMPT  AWR Capacity Forecast -- this database as its own target
PROMPT ============================================================

DECLARE
    v_con  VARCHAR2(10)  := SYS_CONTEXT('USERENV', 'CON_ID');
    v_want VARCHAR2(128) := UPPER(TRIM('&container'));
    v_n    NUMBER;
    v_list VARCHAR2(4000);
BEGIN
    IF SYS_CONTEXT('USERENV', 'ISDBA') <> 'TRUE' THEN
        RAISE_APPLICATION_ERROR(-20001, 'Connect AS SYSDBA: this creates the reader and the'
            || ' suite owner and installs into that owner through CURRENT_SCHEMA.');
    END IF;
    IF v_con NOT IN ('0', '1') THEN
        RAISE_APPLICATION_ERROR(-20001, 'Run this in CDB$ROOT, not in '
            || SYS_CONTEXT('USERENV', 'CON_NAME') || ': AWR lives at the CDB level. Name the'
            || ' PDB for the suite with DEFINE container (install.sh: CONTAINER).');
    END IF;
    IF v_con = '0' THEN
        IF v_want IS NOT NULL THEN
            RAISE_APPLICATION_ERROR(-20001, 'This is a non-CDB: leave container empty, not '
                                            || v_want || '.');
        END IF;
    ELSIF v_want IS NOT NULL THEN
        SELECT COUNT(*) INTO v_n FROM v$pdbs
        WHERE  name = v_want AND con_id > 2 AND open_mode = 'READ WRITE';
        IF v_n = 0 THEN
            RAISE_APPLICATION_ERROR(-20001, 'Container ' || v_want
                                            || ' is not a PDB open READ WRITE here.');
        END IF;
    ELSE
        SELECT COUNT(*), LISTAGG(name, ', ') WITHIN GROUP (ORDER BY name)
        INTO   v_n, v_list
        FROM   v$pdbs WHERE con_id > 2 AND open_mode = 'READ WRITE';
        IF v_n <> 1 THEN
            RAISE_APPLICATION_ERROR(-20001, 'This CDB has ' || v_n || ' PDBs open READ WRITE ('
                || NVL(v_list, 'none') || '): name the one for the suite with DEFINE container'
                || ' (install.sh: CONTAINER). Nothing was changed.');
        END IF;
    END IF;
END;
/

SET TERMOUT OFF
COLUMN cap_c   NEW_VALUE cap_container    NOPRINT
COLUMN cap_n   NEW_VALUE cap_self_name    NOPRINT
COLUMN cap_s   NEW_VALUE cap_self_connect NOPRINT
COLUMN cap_g   NEW_VALUE cap_self_gname   NOPRINT
COLUMN cap_r   NEW_VALUE reader           NOPRINT
SELECT CASE WHEN SYS_CONTEXT('USERENV', 'CON_ID') = '1'
            THEN NVL(UPPER(TRIM('&container')),
                     (SELECT MIN(name) FROM v$pdbs WHERE con_id > 2 AND open_mode = 'READ WRITE'))
       END AS cap_c,
       SUBSTR(REGEXP_REPLACE(UPPER(SYS_CONTEXT('USERENV', 'DB_UNIQUE_NAME')), '[^A-Z0-9_]', '_'),
              1, 26) AS cap_n,
       NVL(TRIM('&self_connect'),
           '//' || NVL(l.host, 'localhost') || ':' || NVL(l.port, '1521')
           || '/'
           || NVL((SELECT MIN(network_name) FROM v$services
                   WHERE  con_id = SYS_CONTEXT('USERENV', 'CON_ID')
                     AND  LOWER(name) = LOWER(SYS_CONTEXT('USERENV', 'DB_UNIQUE_NAME')
                                              || NVL2(SYS_CONTEXT('USERENV', 'DB_DOMAIN'),
                                                      '.' || SYS_CONTEXT('USERENV', 'DB_DOMAIN'), NULL))),
                  LOWER(SYS_CONTEXT('USERENV', 'DB_UNIQUE_NAME'))
                  || NVL2(SYS_CONTEXT('USERENV', 'DB_DOMAIN'),
                          '.' || SYS_CONTEXT('USERENV', 'DB_DOMAIN'), NULL))) AS cap_s,
       (SELECT global_name FROM global_name) AS cap_g,
       UPPER(NVL(TRIM('&reader'), CASE WHEN SYS_CONTEXT('USERENV', 'CON_ID') = '1'
                                       THEN 'C##AWRRDR' ELSE 'AWRRDR' END)) AS cap_r
FROM   dual
LEFT JOIN (SELECT CASE WHEN host IN ('0.0.0.0', '::', '*') THEN NULL ELSE host END AS host, port
           FROM  (SELECT REGEXP_SUBSTR(value, '\(HOST *= *([^) ]+)', 1, 1, 'i', 1) AS host,
                         REGEXP_SUBSTR(value, '\(PORT *= *([0-9]+)', 1, 1, 'i', 1) AS port
                  FROM   v$listener_network
                  WHERE  type = 'LOCAL LISTENER'
                    AND  REGEXP_LIKE(value, '\(PROTOCOL *= *TCP *\)', 'i')
                  ORDER  BY value)
           WHERE  ROWNUM = 1) l ON 1 = 1;
COLUMN cap_c  CLEAR
COLUMN cap_n  CLEAR
COLUMN cap_s  CLEAR
COLUMN cap_g  CLEAR
COLUMN cap_r  CLEAR
SET TERMOUT ON

PROMPT   target name     = &cap_self_name
PROMPT   loopback link   = &cap_self_connect  (reader &reader)
PROMPT   suite container = &cap_container
PROMPT   (empty container: a non-CDB, the suite stays here)

-- The reader's password. A new reader, or reader_reset = Y: a random one.
-- An existing reader keeps its own, and the owner's link must answer: look
-- from the owner's container, then come back.
VARIABLE cap_self_pw   VARCHAR2(64)
VARIABLE cap_self_keep VARCHAR2(1)
DECLARE
    c_up  CONSTANT VARCHAR2(26) := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    c_lo  CONSTANT VARCHAR2(26) := 'abcdefghijklmnopqrstuvwxyz';
    c_dg  CONSTANT VARCHAR2(10) := '0123456789';
    c_sp  CONSTANT VARCHAR2(3)  := '_#$';
    v_n   NUMBER;
    v_pw  VARCHAR2(64);
    v_j   PLS_INTEGER;
    v_tmp VARCHAR2(1);
    TYPE t_chars IS TABLE OF VARCHAR2(1) INDEX BY PLS_INTEGER;
    v_c   t_chars;

    FUNCTION rnd(p_n IN PLS_INTEGER) RETURN PLS_INTEGER IS
    BEGIN
        RETURN MOD(TO_NUMBER(RAWTOHEX(DBMS_CRYPTO.RANDOMBYTES(4)), 'XXXXXXXX'), p_n);
    END rnd;

    FUNCTION pick(p_set IN VARCHAR2) RETURN VARCHAR2 IS
    BEGIN
        RETURN SUBSTR(p_set, rnd(LENGTH(p_set)) + 1, 1);
    END pick;
BEGIN
    SELECT COUNT(*) INTO v_n FROM dba_users WHERE username = '&reader';
    IF v_n > 0 AND NVL(UPPER(TRIM('&reader_reset')), 'N') <> 'Y' THEN
        :cap_self_keep := 'Y';
        :cap_self_pw   := NULL;
        RETURN;
    END IF;
    :cap_self_keep := 'N';
    -- Two of each class, 19 from all of them, shuffled (Fisher-Yates), behind
    -- a letter: what ora12c_strong_verify_function asks, and no quote.
    FOR i IN 1 .. 27 LOOP
        v_c(i) := pick(CASE WHEN i <= 2 THEN c_up WHEN i <= 4 THEN c_lo WHEN i <= 6 THEN c_dg
                            WHEN i <= 8 THEN c_sp ELSE c_up || c_lo || c_dg || c_sp END);
    END LOOP;
    FOR i IN REVERSE 2 .. v_c.COUNT LOOP
        v_j      := rnd(i) + 1;
        v_tmp    := v_c(i);
        v_c(i)   := v_c(v_j);
        v_c(v_j) := v_tmp;
    END LOOP;
    v_pw := pick(c_up || c_lo);
    FOR i IN 1 .. v_c.COUNT LOOP
        v_pw := v_pw || v_c(i);
    END LOOP;
    IF LENGTH(v_pw) < 24 OR NOT REGEXP_LIKE(v_pw, '^[A-Za-z]')
       OR REGEXP_COUNT(v_pw, '[[:upper:]]') < 2 OR REGEXP_COUNT(v_pw, '[[:lower:]]') < 2
       OR REGEXP_COUNT(v_pw, '[[:digit:]]') < 2 OR REGEXP_COUNT(v_pw, '[_#$]') < 2
       OR REGEXP_LIKE(v_pw, '["'']') THEN
        RAISE_APPLICATION_ERROR(-20001, 'The generated reader password breaks its own rules. Nothing was changed.');
    END IF;
    :cap_self_pw := v_pw;
END;
/
BEGIN
    IF :cap_self_keep = 'Y' AND '&cap_container' IS NOT NULL THEN
        EXECUTE IMMEDIATE 'ALTER SESSION SET CONTAINER = '
                          || DBMS_ASSERT.SIMPLE_SQL_NAME('&cap_container');
    END IF;
END;
/
-- DBMS_OUTPUT is per container: enable it again where the session is now.
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED
DECLARE
    v_owner VARCHAR2(128) := UPPER(NVL(TRIM('&owner'), 'AWRCAP'));
    v_name  VARCHAR2(26)  := '&cap_self_name';
    v_n     NUMBER;
    v_user  VARCHAR2(128);
    v_ping  VARCHAR2(4000);
BEGIN
    IF :cap_self_keep <> 'Y' THEN
        RETURN;
    END IF;
    SELECT COUNT(*) INTO v_n FROM dba_objects
    WHERE  owner = v_owner AND object_name = 'CAP_REPO'
      AND  object_type = 'PACKAGE BODY' AND status = 'VALID';
    IF v_n > 0 THEN
        BEGIN
            EXECUTE IMMEDIATE 'SELECT link_user FROM ' || DBMS_ASSERT.ENQUOTE_NAME(v_owner)
                              || '.cap_target WHERE target_name = :1'
                INTO v_user USING v_name;
        EXCEPTION
            WHEN NO_DATA_FOUND THEN v_user := NULL;
        END;
        IF v_user = '&reader' THEN
            EXECUTE IMMEDIATE 'BEGIN :r := ' || DBMS_ASSERT.ENQUOTE_NAME(v_owner)
                              || '.cap_repo.ping(:n); END;'
                USING OUT v_ping, v_name;
            IF v_ping IS NULL THEN
                DBMS_OUTPUT.PUT_LINE('  reader &reader exists and the link of ' || v_owner
                                     || ' answers: its password is kept');
                RETURN;
            END IF;
        END IF;
    END IF;
    RAISE_APPLICATION_ERROR(-20001, 'Reader &reader exists and this run does not know its password:'
        || ' owner ' || v_owner || ' has no link through it that answers'
        || CASE WHEN v_ping IS NOT NULL THEN ' (' || SUBSTR(v_ping, 1, 200) || ')' END
        || '. Nothing was changed. Either give it a new password with DEFINE reader_reset = Y'
        || ' (install.sh READER_RESET=Y, quickstart.sh CAP_READER_RESET=Y): every other repository'
        || ' that logs in as &reader then fails until cap_repo.set_link_password runs there.'
        || ' Or name another reader: DEFINE reader (install.sh READER, quickstart.sh CAP_READER).');
END;
/
-- Back to the root, as a plain statement: from inside a PDB, PL/SQL may not
-- switch the container (ORA-01031 on EXECUTE IMMEDIATE, verified 19.27).
-- SQL*Plus has no IF, so the statement's SET clause is a variable: the
-- switch, or the current schema set to itself when the session never left.
SET TERMOUT OFF
COLUMN cap_bk NEW_VALUE cap_self_back NOPRINT
SELECT CASE WHEN :cap_self_keep = 'Y' AND '&cap_container' IS NOT NULL
            THEN 'CONTAINER = CDB$ROOT'
            ELSE 'CURRENT_SCHEMA = ' || SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')
       END AS cap_bk
FROM   dual;
COLUMN cap_bk CLEAR
SET TERMOUT ON
-- The check above only read, but the link probe of a release before 27.1
-- leaves a transaction open in the PDB (closing a link opens one), and the
-- root's first GRANT would stop on it (ORA-65023).
ROLLBACK;
ALTER SESSION SET &cap_self_back;
UNDEFINE cap_self_back

DEFINE reader_pw      = ''
DEFINE reader_pw_bind = ':cap_self_pw'
@@target/prepare.sql
SET DEFINE '&'
WHENEVER SQLERROR EXIT FAILURE
@@target/check.sql
SET DEFINE '&'
SET FEEDBACK OFF
WHENEVER SQLERROR EXIT FAILURE

BEGIN
    IF '&cap_container' IS NOT NULL THEN
        EXECUTE IMMEDIATE 'ALTER SESSION SET CONTAINER = '
                          || DBMS_ASSERT.SIMPLE_SQL_NAME('&cap_container');
    END IF;
END;
/
SET SERVEROUTPUT ON SIZE UNLIMITED FORMAT WRAPPED

WHENEVER SQLERROR CONTINUE
