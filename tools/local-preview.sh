#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
if (( EUID == 0 )); then echo 'Launch the preview as your ordinary OS account.' >&2; exit 1; fi
pgbin="${PGBIN:-$(pg_config --bindir)}"
base="$PWD/.local/preview"
mkdir -p -m 700 "$base/socket"
chmod 700 "$base" "$base/socket"
exec 9>"$base/process.lock"
flock -n 9 || { echo 'Preview is already running.' >&2; exit 1; }
if [[ ! -s "$base/db/PG_VERSION" ]]; then "$pgbin/initdb" -D "$base/db" --auth=trust --encoding=UTF8 --locale=C >/dev/null; fi
"$pgbin/pg_ctl" -D "$base/db" -l "$base/postgres.log" -o "-h '' -k $base/socket -p 5432" -w start >/dev/null
child=""
cleanup() {
 if [[ -n "$child" ]]; then kill -TERM "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
 "$pgbin/pg_ctl" -D "$base/db" -m fast stop >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
unset PGPASSWORD PGSERVICE PGSERVICEFILE
export PGHOST="$base/socket" PGPORT=5432 PGUSER="$(id -un)" PGDATABASE=postgres
if [[ "$(psql -XAtqc "SELECT 1 FROM pg_database WHERE datname='commerce_preview'")" != 1 ]]; then
 psql -X -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE ROLE commerce_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_onboarding_operator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_catalog_moderator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_public_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE commerce_checkout_processor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE commerce_preview;
SQL
fi
export PGDATABASE=commerce_preview
# Existing local clusters predate the isolated worker login.
if [[ "$(psql -XAtqc "SELECT 1 FROM pg_roles WHERE rolname='commerce_expiry_worker'")" != 1 ]]; then
 psql -X -v ON_ERROR_STOP=1 -q -c 'CREATE ROLE commerce_expiry_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;'
fi
psql -X -v ON_ERROR_STOP=1 -q -c 'CREATE TABLE IF NOT EXISTS public.preview_migrations(name text PRIMARY KEY, digest text NOT NULL)'
for p in db/[0-9]*.sql; do
 name="$(basename "$p")"; [[ "$name" =~ ^[0-9]+_[a-z_]+\.sql$ ]] || exit 1
 sum="$(sha256sum "$p"|cut -d' ' -f1)"
 current="$(psql -XAtqc "SELECT digest FROM public.preview_migrations WHERE name='$name'")"
 if [[ -z "$current" ]]; then
  # The source migration is already wrapped; add the tracking receipt to its same transaction.
  { sed '$d' "$p"; printf "INSERT INTO public.preview_migrations(name,digest) VALUES('%s','%s');\nCOMMIT;\n" "$name" "$sum"; } | psql -X -v ON_ERROR_STOP=1 -q
 elif [[ "$current" != "$sum" ]]; then
  echo "Versioned migration changed: $name" >&2; exit 1
 fi
done
if [[ "${COMMERCE_PREVIEW_DEMO:-0}" == 1 && ! -e "$base/demo-login.json" ]]; then
 node tools/seed-preview.mjs "$base/demo-login.json"
fi
if [[ "${COMMERCE_PREVIEW_DEMO:-0}" == 1 ]]; then
 node tools/seed-preview-variants.mjs
fi
export COMMERCE_ENABLE_LOCAL_INSTALLMENT_EXERCISE=0
if [[ "${COMMERCE_PREVIEW_DEMO:-0}" == 1 ]]; then
 export COMMERCE_ENABLE_LOCAL_INSTALLMENT_EXERCISE=1
fi
export COMMERCE_ENABLE_LOCAL_PAYMENT_EXERCISE=0
if [[ "${COMMERCE_PREVIEW_DEMO:-0}" == 1 && "${COMMERCE_ENABLE_LOCAL_CHECKOUT:-0}" == 1 ]]; then
 export COMMERCE_ENABLE_LOCAL_PAYMENT_EXERCISE=1
fi
if [[ "${COMMERCE_PREVIEW_DEMO:-0}" == 1 ]]; then
 export COMMERCE_ENABLE_LOCAL_LISTING_ADMISSION="${COMMERCE_ENABLE_LOCAL_LISTING_ADMISSION:-1}"
 export COMMERCE_ENABLE_LOCAL_LISTING_CANCEL="${COMMERCE_ENABLE_LOCAL_LISTING_CANCEL:-1}"
 export COMMERCE_ENABLE_LOCAL_BROAD_RANGE="${COMMERCE_ENABLE_LOCAL_BROAD_RANGE:-1}"
 export COMMERCE_ENABLE_LOCAL_NARROW_RANGE="${COMMERCE_ENABLE_LOCAL_NARROW_RANGE:-1}"
 export COMMERCE_ENABLE_LOCAL_RECENT_ANCHOR="${COMMERCE_ENABLE_LOCAL_RECENT_ANCHOR:-1}"
else
 export COMMERCE_ENABLE_LOCAL_LISTING_ADMISSION=0 COMMERCE_ENABLE_LOCAL_LISTING_CANCEL=0 COMMERCE_ENABLE_LOCAL_BROAD_RANGE=0 COMMERCE_ENABLE_LOCAL_NARROW_RANGE=0 COMMERCE_ENABLE_LOCAL_RECENT_ANCHOR=0
fi
export PGUSER=commerce_runtime COMMERCE_MEDIA_ROOT="$base/media"
node src/server.mjs & child=$!
wait "$child"
