#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if (( EUID == 0 )); then echo 'Run the isolated database test as a non-root user.' >&2; exit 1; fi
pgbin="${PGBIN:-$(pg_config --bindir)}"
base="$(mktemp -d /tmp/commerce-pg.XXXXXXXX)"
chmod 700 "$base"
cleanup(){
 "$pgbin/pg_ctl" -D "$base/db" -m fast stop >/dev/null 2>&1 || true
 rm -rf -- "$base"
}
trap cleanup EXIT
mkdir "$base/socket"
"$pgbin/initdb" -D "$base/db" --auth=trust --encoding=UTF8 --locale=C >/dev/null
"$pgbin/pg_ctl" -D "$base/db" -l "$base/log" -o "-h '' -k $base/socket -p 5432" -w start >/dev/null
export PGHOST="$base/socket" PGPORT=5432 PGUSER="$(id -un)" PGDATABASE=postgres
unset PGPASSWORD PGSERVICE PGSERVICEFILE
psql -X -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE ROLE commerce_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_onboarding_operator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_public_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_checkout_processor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_catalog_moderator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE commerce;
SQL
export PGDATABASE=commerce COMMERCE_PG_TEST=1
for file in db/[0-9]*.sql; do psql -X -v ON_ERROR_STOP=1 -q -f "$file"; done
node --test --test-concurrency=1
