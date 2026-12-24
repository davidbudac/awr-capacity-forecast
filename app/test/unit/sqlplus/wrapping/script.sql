SET APPINFO OFF
SET APPINFO "AWRCAP/app/test/unit/sqlplus/wrapping/script.sql"
SPOOL a2.txt
PROMPT a        b                c
SET SERVEROUTPUT ON
EXEC dbms_output.put_line('q        b                c     '||chr(9)||'z')
SELECT 'a        b                c     '||chr(9)||'z' x FROM dual;
SELECT 1 a, 2 b, 'x' c, rpad('y',100,'y') d, 3 e FROM dual;
SELECT 1 a, 2 b, 'x' c, rpad('y',30,'y') d, 3 e FROM dual;
SET TRIMOUT OFF
SELECT 'abc' x, 3 e FROM dual;
PROMPT trailing   
SET TRIMOUT ON
SET TRIMSPOOL ON
SELECT 'abc' x, 3 e FROM dual;
SET TAB OFF
SELECT 'abc' x, 3 e FROM dual;
SET LINESIZE 40
SELECT 'abc' x, 3 e, rpad('y',30,'y') d, 3 f, 'z' z, rpad('u',25,'u') uu, 5 g FROM dual;
SELECT rpad('u',130,'uvwxyz123') uu, 5 g FROM dual;
SELECT rpad('u',130,'uvwx yz123') uu, 5 g FROM dual CONNECT BY LEVEL<3;
COLUMN uu FORMAT A10 WORD_WRAPPED
COLUMN d FORMAT A5 TRUNCATED HEADING 'two|lines here'
COLUMN g HEADING 'n1|n2|n3'
SELECT rpad('u',33,'uvwx yz123') uu, 5 g, 'abcdefghi' d FROM dual CONNECT BY LEVEL<3;
SELECT rpad('u',13,'uvwx yz123') uu, 5 g, 'abcdefghi' d FROM dual CONNECT BY LEVEL<3;
SELECT rpad('u',9,'uvwx yz123') uu, 5 g, 'abcdefghi' d FROM dual CONNECT BY LEVEL<3;
SPOOL OFF
SET LINESIZE 60
SET WRAP ON
CLEAR COLUMNS
SET TAB OFF
SET LINESIZE 60
COLUMN w FORMAT A10 WORD_WRAPPED
SELECT 'aaa bbb ccc' w FROM dual;
SELECT 'aaaaaaaaaa bbb ccc' w FROM dual;
SELECT 'aaaaaaaaaa  bbb ccc' w FROM dual;
SELECT 'aaaaaaaaaaaaaaaaaaaaaaaa bbb ccc' w FROM dual;
SELECT '  aaa bbbbbbb cc ' w FROM dual;
SELECT 'aaa'||chr(10)||'bbb ccc' w FROM dual;
SELECT 'aaa'||chr(10)||chr(10)||'bbb ccc'||chr(10) w FROM dual;
SELECT 'aaa bbb,ccc-ddd/eee' w FROM dual;
SELECT 'aaa        bbb' w FROM dual;
SELECT 'aaaaaaaaaa'||chr(10)||'bbb ccc' w FROM dual;
SELECT 'aaa'||chr(9)||'bbb ccc dd' w FROM dual;
SELECT '          bbb' w FROM dual;
SELECT '           ' w, 'x' y FROM dual;
SELECT 'a             b' w, 'x' y FROM dual;
SELECT 'aaaaaaa    b' w, 'x' y FROM dual;
SELECT 'aaaa bbbbb   ' w, 'x' y FROM dual;
COLUMN w FORMAT A10 WRAPPED
SELECT 'aaa bbb ccc' w FROM dual;
SELECT 'aaaaaaaaaa bbb ccc' w FROM dual;
SELECT 'aaa'||chr(10)||'bbb ccc' w, 'x' y FROM dual;
SELECT 'aaa'||chr(10)||chr(10)||'bbb ccc'||chr(10) w, 'x' y FROM dual;
SELECT 'aaaaaaaaaa'||chr(10)||'bbb ccc' w FROM dual;
SELECT 'aaa'||chr(9)||'bbb ccc dd' w, 'x' y FROM dual;
SELECT 'aaa'||chr(13)||chr(10)||'bbb ccc dd' w, 'x' y FROM dual;
SELECT 'aaaaaaaaaa   ' w, 'x' y FROM dual;
COLUMN w FORMAT A10 TRUNCATED
SELECT 'aaa'||chr(10)||'bbb ccc' w, 'x' y FROM dual;
SELECT 'aaaaaaaaaaaaaaaaa'||chr(10)||'bbb ccc' w, 'x' y FROM dual;
COLUMN w FORMAT A3 HEADING 'long heading'
SELECT 'aaaaaaaaaaaaaaaaa' w, 'x' y FROM dual;
COLUMN w FORMAT 99 HEADING 'long heading'
SELECT 1 w, 'x' y FROM dual;
COLUMN w FORMAT A9 JUSTIFY RIGHT HEADING 'WO|R'
SELECT 'aaa' w, 'x' y FROM dual;
COLUMN w FORMAT A9 JUSTIFY CENTER HEADING 'WORT'
SELECT 'aaa' w, 'x' y FROM dual;
COLUMN w FORMAT 9999 JUSTIFY LEFT HEADING 'WO'
SELECT 1 w, 'x' y FROM dual;
COLUMN w CLEAR
COLUMN w FORMAT A3
SELECT 12345 w FROM dual;
COLUMN w FORMAT 999
SELECT 'abc' w FROM dual;
COLUMN w CLEAR
COLUMN w HEADING ''
SELECT 'abc' w, 'x' y FROM dual;
COLUMN w HEADING 'a||b'
SELECT 'abc' w, 'x' y FROM dual;
COLUMN w HEADING foo
SELECT 'abc' w, 'x' y FROM dual;
SELECT 'abc' W, 'x' "MiXed|case" FROM dual;
SELECT 1 w, NULL y, NULL longname FROM dual;
SELECT 'aaaa' FROM dual;
SELECT 1+1, 'ab'||'cd', dummy FROM dual;
SET NULL '(n)'
SELECT TO_NUMBER(NULL) a, CAST(NULL AS VARCHAR2(10)) b, CAST(NULL AS VARCHAR2(1)) c FROM dual;
SET UNDERLINE =
SELECT 1 a FROM dual;
SET UNDERLINE OFF
SELECT 1 a FROM dual;
SET UNDERLINE ON
SET HEADSEP OFF
COLUMN w HEADING 'a|b'
SELECT 1 w FROM dual;
SET HEADSEP |
SET COLSEP ' | '
SELECT 1 w, 'x' y, 3 z FROM dual;
