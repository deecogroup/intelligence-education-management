-- One-time database bootstrap, run by a database administrator (not by migrations).
-- Creates the roles the app needs and the database owned by the migration role.
--
--   psql -v owner_password=... -v app_password=... [-v support_password=...] -v db_name=iem \
--        -f scripts/db/bootstrap.sql
--
-- iem_owner : owns the schema; runs migrations and the seed. NOT superuser, NOT BYPASSRLS.
--             Because row-level security is FORCED on tenant-owned tables, even this role
--             sees no tenant rows without app.tenant_id set.
-- iem_app   : the role the web app connects as. Only DML grants given by migrations.
--             NOSUPERUSER, NOBYPASSRLS, cannot create objects.
-- iem_support : platform support access (ADR 0027). No table rights; only the admin host connects as it.
--             Without support_password a new role cannot log in, and an existing role keeps its
--             password and login setting.
--
-- The last step takes large-object functions away from PUBLIC, which only a superuser can do. The
-- script stops with an error if iem_support could still execute one; everything for iem_owner and
-- iem_app is done by then.
--
-- Safe to re-run: roles and database are created only if missing; passwords that are given are
-- reset.
\set ON_ERROR_STOP on
\if :{?support_password}
\else
  \set support_password ''
\endif
SELECT :'support_password' <> '' AS support_login \gset

SELECT format('CREATE ROLE iem_owner LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'iem_owner') \gexec
SELECT format('CREATE ROLE iem_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'iem_app') \gexec
-- NOLOGIN until the large-object check below has passed.
SELECT 'CREATE ROLE iem_support NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOINHERIT'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'iem_support') \gexec

ALTER ROLE iem_owner WITH LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'owner_password';
ALTER ROLE iem_app WITH LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'app_password';
ALTER ROLE iem_support WITH NOSUPERUSER NOBYPASSRLS NOINHERIT CONNECTION LIMIT 5;

SELECT format('CREATE DATABASE %I OWNER iem_owner', :'db_name')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db_name') \gexec

\connect :db_name
-- On PostgreSQL 15+ the public schema belongs to the database owner (iem_owner).
ALTER SCHEMA public OWNER TO iem_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO iem_app;
REVOKE CREATE ON DATABASE :"db_name" FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE :"db_name" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db_name" TO iem_app;
GRANT CONNECT ON DATABASE :"db_name" TO iem_support;
GRANT USAGE ON SCHEMA public TO iem_support;

-- ADR 0027 §6: large objects are a write path outside our tables, open to PUBLIC by default. The
-- app does not use them. The revoke holds for this database only: run this script again after
-- restoring into a new database. A non-superuser gets only a warning here, hence the check.
SELECT format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', p.oid::regprocedure)
FROM pg_proc p
WHERE p.pronamespace = 'pg_catalog'::regnamespace
  AND (p.proname LIKE 'lo\_%' OR p.proname IN ('loread', 'lowrite'))
  -- Only what is still open: lo_import and lo_export are superuser-only already, and revoking them
  -- without that right is an error that would skip the check below.
  AND has_function_privilege('iem_support', p.oid, 'EXECUTE') \gexec

SELECT count(*) > 0 AS large_objects_open
FROM pg_proc p
WHERE p.pronamespace = 'pg_catalog'::regnamespace
  AND (p.proname LIKE 'lo\_%' OR p.proname IN ('loread', 'lowrite'))
  AND has_function_privilege('iem_support', p.oid, 'EXECUTE') \gset
\if :large_objects_open
  ALTER ROLE iem_support NOLOGIN;
  DO $$ BEGIN
    RAISE EXCEPTION 'iem_support can still execute large-object functions: run this script as a superuser (ADR 0027 §6). iem_support was left unable to log in.';
  END $$;
\endif

\if :support_login
  SELECT format('ALTER ROLE iem_support WITH LOGIN PASSWORD %L', :'support_password') \gexec
\endif
