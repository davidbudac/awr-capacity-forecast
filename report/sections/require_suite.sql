--
-- report/sections/require_suite.sql -- stop a report script when the suite
-- is not installed in CURRENT_SCHEMA (no view CAP_CFG there): one ORA-20004
-- line that says what to do, then EXIT FAILURE. Without it the knob lookups
-- fail and SQL*Plus prompts for the substitution variables they leave
-- undefined (a hang under cron). SQL*Plus has no other way to end a script
-- early, so an interactive session ends too. Included by report/scope.sql
-- (every driver that takes a scope) and the drill scripts. Leaves TERMOUT ON
-- and WHENEVER SQLERROR CONTINUE, the setting every caller runs with.
--
SET TERMOUT ON
WHENEVER SQLERROR EXIT FAILURE
DECLARE
    n PLS_INTEGER;
BEGIN
    SELECT COUNT(*) INTO n
    FROM   all_objects
    WHERE  owner = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')
      AND  object_name = 'CAP_CFG'
      AND  object_type = 'VIEW';
    IF n = 0 THEN
        RAISE_APPLICATION_ERROR(-20004, 'AWRCAP is not installed in schema '
            || SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') || ' (no view CAP_CFG). Connect as the'
            || ' suite owner, or as SYSDBA run ALTER SESSION SET CURRENT_SCHEMA = <owner>'
            || ' (and SET CONTAINER to its PDB), then run the report again.');
    END IF;
END;
/
WHENEVER SQLERROR CONTINUE
