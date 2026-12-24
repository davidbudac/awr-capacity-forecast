SET APPINFO OFF
SET APPINFO "AWRCAP/app/test/unit/sqlplus/lexer/script.sql"
SET TAB OFF
SET LINESIZE 100
SET TRIMSPOOL ON
SPOOL d1.txt
DEFINE v = abc
SELECT '&v' x -- comment &v ;
FROM dual;
SELECT '&v.x' x /* c; &v ;
FROM foo;
/
*/ FROM dual;
SELECT 1 x FROM dual

SELECT 2 x FROM dual;
SELECT 1 x FROM dual
/
SELECT 3 x
  FROM dual  ;  
SELECT 4 x FROM dual; -- trailing
SELECT 5 x FROM dual;
SELECT 6 x
FROM dual
.
PROMPT after dot
/
SET SQLBLANKLINES ON
SELECT 7 x

FROM dual;
SET SQLBLANKLINES OFF
PROMPT &v.def &&v x&v..y "&v"
PROMPT a -
continued
PROMPT ends semi;
PROMPT ends semi ;  
PROMPT
PROMPT    lead
PROMPT	tab
prompt lower 'quote' "dq"
SELECT 'a;
b' x FROM dual;
SELECT 'it''s; ' x FROM dual;
SELECT 'x' x, -
 'y' y FROM dual;
  SELECT 8 x FROM dual;
WITH a AS (SELECT 1 x FROM dual)
SELECT x FROM a;
/* a comment
 over lines ; with semi
*/
/* hint */ SELECT 9 x FROM dual;
-- comment then -
SELECT 10 x FROM dual;
REM foo -
SELECT 11 x FROM dual;
SELECT q'[a;'b]' x FROM dual;
SET VERIFY OFF
SELECT '&v' x FROM dual;
SET DEFINE OFF
SELECT '&v' x FROM dual;
SET DEFINE ~
SELECT '&v ~v ~v.x' x FROM dual;
SET DEFINE ON
SELECT '&v ~v' x FROM dual;
SET DEFINE '&'
SET ESCAPE \
SELECT '\&v' x FROM dual;
SET ESCAPE OFF
SELECT 'a & b' x FROM dual;
SELECT 'a&' x FROM dual;
SELECT 'a&%b' x FROM dual;
SELECT 'a&_x &V &v_ &v#' x FROM dual;
SPOOL OFF
SET ESCAPE OFF
CLEAR COLUMNS
SET TAB OFF
SET SERVEROUTPUT ON
SELECT 5 -
 3 x FROM dual;
SELECT 5
-- -------------
 , 4 y FROM dual;
SELECT 5 -- foo -
 , 4 y FROM dual;
BEGIN
-- ------------
 dbms_output.put_line(5 -
  3);
 -- foo -
 dbms_output.put_line('x');
END;
/
PROMPT a-
b
PROMPT a -   
b
PROMPT a--
PROMPT c
EXEC dbms_output.put_line( -
 'x' -
 );
COLUMN x -
 FORMAT 999 -
 HEADING 'f-o'
SELECT 1 x FROM dual;
EXEC dbms_output.put_line('a;b');;
EXEC dbms_output.put_line('a')  ;  
EXEC NULL
EXEC  :nob := 1
SELECT :nob FROM dual;
0123456789
01234567890
foo_bar(x);
  indented foo
SET LINESIZE 40
COLUMN b CLEAR
SELECT 1 a, RPAD('x',29,'x') b FROM dual;
SELECT 1 a, RPAD('x',28,'x') b FROM dual;
SELECT RPAD('x',28,'x') b, 1 a FROM dual;
SELECT RPAD('x',29,'x') b, 1 a FROM dual;
SELECT RPAD('x',30,'x') b, 1 a FROM dual;
SELECT 1 a, RPAD('x',38,'x') b, 'z' c, 'w' d FROM dual;
SELECT RPAD('x',38,'x') b, 'z' c, 'w' d FROM dual;
SELECT RPAD('x',200,'xyz a') b, 'z' c, 'w' d FROM dual;
SELECT 1 a FROM dual;
PROMPT x
SET ECHO OFF
WITH FUNCTION f RETURN NUMBER IS BEGIN RETURN 1; END;
SELECT f FROM dual
/
select 1 a from dual;
Select 1 a from dual
 /
SELECT 1 a from dual
 / 
begin null; end;
.
/
SELECT 1 a, 2 b
FROM dual
;
SELECT 1 a, 2 b
FROM dual
; foo
;
@@sub/nest a "b c" -
 d
PROMPT [&1] [&2] [&3]
@nofile
