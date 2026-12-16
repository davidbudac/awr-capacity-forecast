--
-- test/seam_install.sql -- install the suite with deploy_mode = repository
-- (the production seam, ddl/13) for test/seam_test.sql. Run from the repo
-- root, as the harness does: test/dbmint_seam_test.sh runs it after
-- test/fixture_install.sql. A step of its own because install.sql reads
-- &&deploy_mode, which must be defined before it starts.
--
SET APPINFO OFF
SET APPINFO "AWRCAP/test/seam_install.sql"
DEFINE deploy_mode = repository
@install.sql
