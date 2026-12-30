#!/bin/sh
# Runs once on first start of the local docker-compose Postgres (docker-entrypoint-initdb.d).
# Local development only: the passwords match .env.example.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -v owner_password=dev_owner_pw -v app_password=dev_app_pw -v support_password=dev_support_pw -v db_name=iem \
  -f /bootstrap/bootstrap.sql
