SET APPINFO OFF
SET APPINFO "AWRCAP/app/test/unit/sqlplus/errors/script.sql"
SET TAB OFF
SET LINESIZE 60
SPOOL g3.txt
SELECT foo, 'a very long line that is longer than the line size of sixty characters', bar FROM dual;
SELECT 'a very long line that is longer than the line size of sixty characters', foo FROM dual;
SELECT 1,
       'a very long line that is longer than the line size of sixty characters', foo FROM dual;
EXEC raise_application_error(-20001, 'aa bb cc dd ee ff gg hh ii jj kk ll mm nn oo pp qq rr ss tt uu vv ww xx yy zz'||rpad('x',70,'y'))
SELECT * FROM nonexist;
SELECT TO_NUMBER('x') FROM dual;
SELECT TO_NUMBER(dummy) FROM dual;
SELECT CASE WHEN level > 3 THEN 1/0 ELSE level END x FROM dual CONNECT BY level<6;
BEGIN
  dbms_output.put_line(1) x;
END;
/
BEGIN
  raise no_data_found;
END;
/
BEGIN
  EXECUTE IMMEDIATE 'select foo from dual';
END;
/
DECLARE x NUMBER; BEGIN SELECT foo INTO x FROM dual; END;
/
SET TRIMSPOOL ON
SELECT * FROM nonexist;
SPOOL OFF
EXEC raise_application_error(-20001, 'aa   bb  cc'||chr(9)||'dd  '||chr(10)||'   ee ff'||chr(10)||chr(10)||'gg')
EXEC raise_application_error(-20001, 'aa   bb  cc'||rpad('x',50,'x'))
EXEC raise_application_error(-20001, rpad('x',50,'x'))
EXEC raise_application_error(-20001, rpad('x',49,'x'))
EXEC raise_application_error(-20001, rpad('x',48,'x'))
EXEC raise_application_error(-20001, rpad('x',47,'x')||' yy')
SET SERVEROUTPUT ON
SELECT 1/0 FROM dual;
SELECT TO_CHAR(1/0)||'abcdefgh ijkl mnop' FROM dual WHERE dummy='X' AND 'abcdefgh' = 'abcdefgh' AND 1/0=2;
SELECT * FROM (SELECT 1 a FROM dual;
WHENEVER SQLERROR EXIT SQL.SQLCODE ROLLBACK
WHENEVER FOO
WHENEVER SQLERROR
foo bar
SET FOO 1
SELECT CASE WHEN level > 40 THEN 1/0 ELSE level END x FROM dual CONNECT BY level<60;
PROMPT not reached
