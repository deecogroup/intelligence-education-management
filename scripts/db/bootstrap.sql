-- One-time database bootstrap, run by a database administrator (not by migrations).
-- Creates the two roles the app needs and the database owned by the migration role.
--
--   psql -v owner_password=... -v app_password=... -v db_name=iem -f scripts/db/bootstrap.sql
--
-- iem_owner : owns the schema; runs migrations and the seed. NOT superuser, NOT BYPASSRLS.
--             Because row-level security is FORCED on tenant-owned tables, even this role
--             sees no tenant rows without app.tenant_id set.
-- iem_app   : the role the web app connects as. Only DML grants given by migrations.
--             NOSUPERUSER, NOBYPASSRLS, cannot create objects.
--
-- Safe to re-run: roles and database are created only if missing; passwords are reset.
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE iem_owner LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'iem_owner') \gexec
SELECT format('CREATE ROLE iem_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'iem_app') \gexec

ALTER ROLE iem_owner WITH LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'owner_password';
ALTER ROLE iem_app WITH LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'app_password';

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
