SET APPINFO OFF
SET APPINFO "AWRCAP/app/test/unit/sqlplus/output/script.sql"
SPOOL b2.txt
SET LINESIZE 40
SET SERVEROUTPUT ON
EXEC dbms_output.put_line('  aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm'||chr(10)||'  second  line'||chr(10)||chr(10)||'x')
EXEC dbms_output.put_line(''); dbms_output.put_line('   '); dbms_output.put_line(null); dbms_output.put_line('z   ');
SET SERVEROUTPUT ON FORMAT WRAPPED
EXEC dbms_output.put_line('  aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm'||chr(10)||'  second  line'||chr(10)||chr(10)||'x')
EXEC dbms_output.put_line(''); dbms_output.put_line('   '); dbms_output.put_line(null); dbms_output.put_line('z   ');
EXEC dbms_output.put_line('a'||chr(9)||'b'||chr(9)||'  '||chr(13)||'c'||chr(0)||'d');
SET SERVEROUTPUT ON FORMAT TRUNCATED
EXEC dbms_output.put_line('  aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm'||chr(10)||'  second  line'||chr(10)||chr(10)||'x')
EXEC dbms_output.put('no newline')
EXEC dbms_output.put_line(rpad('x',40,'x'))
SET SERVEROUTPUT ON FORMAT WORD_WRAPPED
EXEC dbms_output.put_line(rpad('x',40,'x'))
EXEC dbms_output.put_line(rpad('x',40,'x')||' y')
EXEC dbms_output.put_line(rpad('x',39,'x')||'  y')
EXEC dbms_output.put_line(rpad('x',90,'x')||'  y')
EXEC dbms_output.put_line(rpad('x',35,'x')||'          yyyy')
SET FEEDBACK OFF
SET TRIMSPOOL ON
EXEC dbms_output.put_line('1  ');dbms_output.put_line('2');
SELECT 1 FROM dual;
BEGIN dbms_output.put_line('before err'); raise_application_error(-20005,'e'); END;
/
DECLARE
 x NUMBER;
BEGIN
 x := 1/0;
END;
/
BEGIN
 x := 1/0;
 y := 1;
END;
/
SET FEEDBACK ON
CREATE_BOGUS foo;
DECLARE
 FUNCTION f RETURN NUMBER IS BEGIN dbms_output.put_line('in f'); RETURN 1; END;
BEGIN NULL; END;
/
SPOOL OFF
SET TRIMSPOOL OFF
SET FEEDBACK ON
SPOOL more.txt
SET LINESIZE 30
SET SERVEROUTPUT ON
EXEC dbms_output.put_line('aaa bbb ccc'||chr(10)||'ddd eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp')
EXEC dbms_output.put_line('aaaaaaaaaaaaaaaaaaaaaaaa ccc'||chr(10)||'ddd eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp')
EXEC dbms_output.put_line('aaaaaaaaaaaaaaaaaaaaaaaaccc'||chr(10)||'ddd   eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp'||chr(10))
EXEC dbms_output.put_line(chr(10)||chr(10)||'  aaa'||chr(10)||chr(10)||'  b  ')
EXEC dbms_output.put_line(chr(9)||'aaa'||chr(10))
SET SERVEROUTPUT ON FORMAT WRAPPED
EXEC dbms_output.put_line('aaaaaaaaaaaaaaaaaaaaaaaaccc'||chr(10)||'ddd eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp'||chr(10))
EXEC dbms_output.put_line(rpad('a',30,'a')||chr(10)||'ddd eee')
EXEC dbms_output.put_line(rpad('a',61,'a'))
EXEC dbms_output.put_line(rpad('a',60,'a'))
SET LINESIZE 30
SET FEEDBACK OFF
SET SERVEROUTPUT ON FORMAT WRAPPED
EXEC dbms_output.put_line('  aaa bbb ccc ddd eee fff ggg hhh iii jjj ')
SET SERVEROUTPUT ON
EXEC dbms_output.put_line('  aaa bbb ccc ddd eee fff ggg hhh iii jjj ')
SET SERVEROUTPUT OFF
SET SERVEROUTPUT ON SIZE UNLIMITED
EXEC dbms_output.put_line('  aaa bbb ccc ddd eee fff ggg hhh iii jjj ')
SPOOL OFF
