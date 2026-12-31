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
CREATE ROLE commerce_expiry_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE commerce;
SQL
export PGDATABASE=commerce COMMERCE_PG_TEST=1
for file in db/[0-9]*.sql; do psql -X -v ON_ERROR_STOP=1 -q -f "$file"; done
if [[ "${1:-}" == catalog-load ]]; then
 if [[ "${COMMERCE_LOAD_METADATA_COMPARE:-0}" == 1 ]]; then
  mkdir "$base/app-before"
  git archive c9a2ae8 src | tar -xf - -C "$base/app-before"
  ln -s "$PWD/node_modules" "$base/app-before/node_modules"
  export COMMERCE_LOAD_BASELINE="$base/app-before/src/server.mjs"
 fi
 node benchmarks/catalog-search.mjs
elif [[ "${1:-}" == seller-activity ]]; then
 node benchmarks/seller-activity.mjs
elif [[ "${1:-}" == checkout-load ]]; then
 node benchmarks/checkout.mjs
elif [[ "${1:-}" == postgres-recovery ]]; then
 COMMERCE_BENCHMARK_CLUSTER="$base" PGBIN="$pgbin" node benchmarks/postgres-recovery.mjs
elif [[ "${1:-}" == app-rollback ]]; then
 baseline=071b713e5ce1e94ee89ddc563766ef62e67e29d5
 mkdir "$base/app-before"
 git archive "$baseline" src | tar -xf - -C "$base/app-before"
 ln -s "$PWD/node_modules" "$base/app-before/node_modules"
 COMMERCE_BENCHMARK_CLUSTER="$base" node benchmarks/app-rollback.mjs
elif [[ "${1:-}" == operator-preview ]]; then
 node --test test/operator-preview.test.mjs
elif [[ "${1:-}" == media-restore ]]; then
 COMMERCE_BENCHMARK_CLUSTER="$base" PGBIN="$pgbin" node benchmarks/media-restore.mjs
else
 node --test --test-concurrency=1
fi
if [[ "${COMMERCE_RESTORE_TEST:-0}" == 1 ]]; then
 psql -X -v ON_ERROR_STOP=1 -q -c 'CREATE DATABASE commerce_restore'
 "$pgbin/pg_dump" -Fc -f "$base/commerce.dump" commerce
 "$pgbin/pg_restore" -d commerce_restore --exit-on-error "$base/commerce.dump" >/dev/null
 query="SELECT concat_ws(':',(SELECT count(*) FROM commerce.tenants),(SELECT count(*) FROM commerce.offers),(SELECT count(*) FROM commerce.checkout_drafts),(SELECT count(*) FROM commerce.seller_review_log),(SELECT count(*) FROM commerce.stock_movements),(SELECT count(*) FROM commerce.subscription_periods),(SELECT count(*) FROM commerce.store_theme_revisions),(SELECT count(*) FROM commerce.local_cart_receipts),(SELECT count(*) FROM commerce.local_orders),(SELECT count(*) FROM commerce.local_fulfillment_events),(SELECT count(*) FROM commerce.local_returns))"
 before="$(psql -XAtqc "$query" commerce)"
 after="$(psql -XAtqc "$query" commerce_restore)"
 [[ "$before" == "$after" && "$after" != '0:0:0:0:0:0:0:0:0:0:0' ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(*) FROM commerce.stores' commerce_restore)" == 0 ]]
 [[ "$(PGUSER=commerce_expiry_worker psql -XAtqc "SELECT has_function_privilege(current_user,'commerce.expire_local_checkout(integer)','EXECUTE')" commerce_restore)" == t ]]
 [[ "$(psql -XAtqc "SELECT has_function_privilege('commerce_runtime','commerce.expire_local_checkout(integer)','EXECUTE') OR has_table_privilege('commerce_expiry_worker','commerce.stock_balances','UPDATE')" commerce_restore)" == f ]]
 barcode_query="SELECT coalesce(jsonb_agg(jsonb_build_array(tenant_id,store_id,id,barcode) ORDER BY id)::text,'[]') FROM commerce.skus WHERE barcode IS NOT NULL"
 barcode_before="$(psql -XAtqc "$barcode_query" commerce)"
 barcode_after="$(psql -XAtqc "$barcode_query" commerce_restore)"
 [[ "$barcode_before" == "$barcode_after" ]]
 [[ "$(psql -XAtqc "SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='commerce.change_draft_barcode(uuid,uuid,uuid,text,text)'::regprocedure" commerce_restore)" == commerce_barcode_editor ]]
 [[ "$(psql -XAtqc "SELECT has_column_privilege('commerce_runtime','commerce.skus','barcode','UPDATE')" commerce_restore)" == f ]]
 [[ -n "${1:-}" || "$barcode_after" != '[]' ]]
 [[ "$(psql -XAtqc "SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='commerce.revoke_disabled_identity_sessions()'::regprocedure" commerce_restore)" == commerce_session_revoker ]]
 [[ "$(psql -XAtqc "SELECT count(*) FROM pg_trigger WHERE tgrelid='commerce.identities'::regclass AND tgname='revoke_disabled_identity_sessions' AND tgenabled='O'" commerce_restore)" == 1 ]]
 [[ "$(psql -XAtqc "SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='commerce.decide_seller_application(uuid,text,text)'::regprocedure" commerce_restore)" == commerce_onboarding_decider ]]
 [[ "$(psql -XAtqc "SELECT has_function_privilege('commerce_runtime','commerce.decide_seller_application(uuid,text,text)','EXECUTE') OR has_table_privilege('commerce_onboarding_operator','commerce.seller_review_log','INSERT')" commerce_restore)" == f ]]
 [[ "$(psql -XAtqc "SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='commerce.public_store(text)'::regprocedure" commerce_restore)" == commerce_public_reader ]]
 seller_gate_snapshot="SELECT jsonb_build_array((SELECT jsonb_agg(tenant_id ORDER BY tenant_id) FROM commerce.seller_factor_tenants),(SELECT jsonb_agg(to_jsonb(f) ORDER BY actor_id) FROM commerce.seller_factors f),(SELECT jsonb_agg(to_jsonb(w) ORDER BY actor_id) FROM commerce.seller_login_windows w),(SELECT count(*) FROM commerce.sessions WHERE seller_factor IS NOT NULL))"
 [[ "$(psql -XAtqc "$seller_gate_snapshot" commerce)" == "$(psql -XAtqc "$seller_gate_snapshot" commerce_restore)" ]]
 # Compare the full redacted stream, not sequence gaps or timestamps alone.
 access_snapshot="SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY event_id),'[]'::jsonb) FROM commerce_access.events e"
 [[ "$(psql -XAtqc "$access_snapshot" commerce)" == "$(psql -XAtqc "$access_snapshot" commerce_restore)" ]]
 [[ "$(psql -XAtqc "SELECT has_schema_privilege('commerce_runtime','commerce_access','USAGE') OR has_table_privilege('commerce_runtime','commerce_access.events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR has_function_privilege('commerce_runtime','commerce_access.capture()','EXECUTE') OR pg_has_role('commerce_runtime','commerce_access_reader','MEMBER')" commerce_restore)" == f ]]
 [[ "$(psql -XAtqc "SELECT has_table_privilege('commerce_access_reader','commerce_access.events','SELECT') AND NOT has_table_privilege('commerce_access_reader','commerce_access.events','INSERT,UPDATE,DELETE,TRUNCATE')" commerce_restore)" == t ]]
 [[ "$(psql -XAtqc "SELECT count(*)=3 FROM pg_trigger WHERE tgname IN ('capture_seller_attempt','capture_seller_session','capture_seller_recovery') AND tgfoid='commerce_access.capture()'::regprocedure AND tgenabled='O'" commerce_restore)" == t ]]
 echo "PASS: private access events, three triggers and isolated reader survived restore"
 [[ "$(psql -XAtqc "SELECT has_table_privilege('commerce_runtime','commerce.seller_factors','SELECT') OR has_table_privilege('commerce_runtime','commerce.seller_factor_tenants','INSERT') OR has_table_privilege('commerce_runtime','commerce.seller_login_windows','UPDATE')" commerce_restore)" == f ]]
 if [[ -z "${1:-}" ]]; then
  [[ "$(psql -XAtqc 'SELECT count(*)>=3 FROM commerce.seller_factors' commerce_restore)" == t ]]
 fi
 reviewer_snapshot="SELECT coalesce(jsonb_agg(jsonb_build_array(l.id,l.operator_user,l.reviewer_id,r.db_login,r.revision) ORDER BY l.id)::text,'[]') FROM commerce.seller_review_log l LEFT JOIN commerce.onboarding_reviewers r ON r.id=l.reviewer_id"
 [[ "$(psql -XAtqc "$reviewer_snapshot" commerce)" == "$(psql -XAtqc "$reviewer_snapshot" commerce_restore)" ]]
 [[ "$(psql -XAtqc "SELECT has_table_privilege('commerce_onboarding_operator','commerce.onboarding_reviewers','UPDATE') OR has_function_privilege('commerce_runtime','commerce.active_reviewer()','EXECUTE')" commerce_restore)" == f ]]
 [[ "$(psql -XAtqc "SELECT count(*) FROM pg_trigger WHERE tgrelid='commerce.onboarding_reviewers'::regclass AND tgname='rotate_reviewer_revision' AND tgenabled='O'" commerce_restore)" == 1 ]]
 if [[ -z "${1:-}" ]]; then
  [[ "$(psql -XAtqc 'SELECT count(DISTINCT reviewer_id)>=2 FROM commerce.seller_review_log' commerce_restore)" == t ]]
 fi
 recovery_snapshot="SELECT jsonb_build_array((SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY id),'[]') FROM commerce.reviewer_recoveries q),(SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY ticket,stage),'[]') FROM commerce.reviewer_recovery_events e),(SELECT coalesce(jsonb_agg(jsonb_build_array(id,factor_version,recovery_hold,revision,can_witness) ORDER BY id),'[]') FROM commerce.onboarding_reviewers))::text"
 [[ "$(psql -XAtqc "$recovery_snapshot" commerce)" == "$(psql -XAtqc "$recovery_snapshot" commerce_restore)" ]]
 [[ "$(psql -XAtqc "SELECT has_table_privilege('commerce_onboarding_operator','commerce.reviewer_recovery_events','INSERT') OR has_function_privilege('commerce_runtime','commerce.approve_recovery(uuid,uuid)','EXECUTE')" commerce_restore)" == f ]]
 if [[ -z "${1:-}" ]]; then
  [[ "$(psql -XAtqc "SELECT EXISTS(SELECT FROM commerce.reviewer_recovery_events WHERE stage='completed')" commerce_restore)" == t ]]
 fi
 if PGUSER=commerce_runtime psql -XAtqc 'SELECT guest_hash FROM commerce.checkout_drafts LIMIT 1' commerce_restore >/dev/null 2>&1; then
  echo 'Restore widened checkout token visibility' >&2; exit 1
 fi
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(*) FROM commerce.subscription_periods' commerce_restore)" == 0 ]]
 [[ "$(psql -XAtqc "SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='commerce.subscription_capacity(uuid)'::regprocedure" commerce_restore)" == commerce_subscription_meter ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(*) FROM commerce.subscription_capacity(gen_random_uuid())' commerce_restore)" == 0 ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(*) FROM commerce.store_theme_revisions' commerce_restore)" == 0 ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc "SELECT preset FROM commerce.public_store_theme('test-theme-a')" commerce_restore)" == electronics ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc "SELECT count(*) FROM commerce.public_store_theme('test-theme-draft')" commerce_restore)" == 0 ]]
 if PGUSER=commerce_runtime psql -XAtqc 'SELECT guest_hash FROM commerce.local_cart_receipts LIMIT 1' commerce_restore >/dev/null 2>&1; then
  echo 'Restore widened cart token visibility' >&2; exit 1
 fi
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(id) FROM commerce.local_orders' commerce_restore)" == 0 ]]
 [[ "$(psql -XAtqc 'SELECT count(*) FROM commerce.local_orders WHERE payment_state<>$$disabled$$' commerce_restore)" == 0 ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(id) FROM commerce.local_fulfillment_events' commerce_restore)" == 0 ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(id) FROM commerce.local_returns' commerce_restore)" == 0 ]]
 [[ "$(psql -XAtqc "SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='commerce.public_weighted_shipping(text,text,jsonb)'::regprocedure" commerce_restore)" == commerce_checkout_processor ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(sku_id) FROM commerce.local_sku_package_weights' commerce_restore)" == 0 ]]
 eta_query="SELECT coalesce(jsonb_agg(local_shipping->'eta' ORDER BY id)::text,'[]') FROM commerce.local_cart_receipts WHERE local_shipping ? 'eta'"
 eta_before="$(psql -XAtqc "$eta_query" commerce)"
 eta_after="$(psql -XAtqc "$eta_query" commerce_restore)"
 [[ "$eta_before" == "$eta_after" && "$eta_before" != '[]' ]]
 code_query="SELECT coalesce(jsonb_agg(simulation_tracking_code ORDER BY id)::text,'[]') FROM commerce.local_fulfillment_events WHERE step=2"
 code_before="$(psql -XAtqc "$code_query" commerce)"
 code_after="$(psql -XAtqc "$code_query" commerce_restore)"
 [[ "$code_before" == "$code_after" && "$code_before" != '[]' ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(simulation_tracking_code) FROM commerce.local_fulfillment_events' commerce_restore)" == 0 ]]
 attempt_query="SELECT coalesce(jsonb_agg(jsonb_build_array(id,state,reason,amount_irr) ORDER BY id)::text,'[]') FROM commerce.local_payment_exercise_attempts"
 attempt_before="$(psql -XAtqc "$attempt_query" commerce)"
 attempt_after="$(psql -XAtqc "$attempt_query" commerce_restore)"
 [[ "$attempt_before" == "$attempt_after" && "$attempt_before" != '[]' ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(id) FROM commerce.local_payment_exercise_attempts' commerce_restore)" == 0 ]]
 return_receipt_query="SELECT coalesce(jsonb_agg(jsonb_build_array(return_id,received_at) ORDER BY return_id)::text,'[]') FROM commerce.local_return_receipts"
 return_receipt_before="$(psql -XAtqc "$return_receipt_query" commerce)"
 return_receipt_after="$(psql -XAtqc "$return_receipt_query" commerce_restore)"
 [[ "$return_receipt_before" == "$return_receipt_after" ]]
 [[ "${COMMERCE_BROWSER_TEST:-0}" != 1 || "$return_receipt_before" != '[]' ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(return_id) FROM commerce.local_return_receipts' commerce_restore)" == 0 ]]
 installment_draft_query="SELECT coalesce(jsonb_agg(jsonb_build_array(id,version,cash_irr,total_irr,step_months,conditions,schedule) ORDER BY id)::text,'[]') FROM commerce.local_installment_drafts"
 installment_before="$(psql -XAtqc "$installment_draft_query" commerce)"
 installment_after="$(psql -XAtqc "$installment_draft_query" commerce_restore)"
 [[ "$installment_before" == "$installment_after" && "$installment_before" != '[]' ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(id) FROM commerce.local_installment_drafts' commerce_restore)" == 0 ]]
 installment_review_query="SELECT coalesce(jsonb_agg(jsonb_build_array(draft_id,submitted_at) ORDER BY draft_id)::text,'[]') FROM commerce.local_installment_review_submissions"
 installment_review_before="$(psql -XAtqc "$installment_review_query" commerce)"
 installment_review_after="$(psql -XAtqc "$installment_review_query" commerce_restore)"
 [[ "$installment_review_before" == "$installment_review_after" && "$installment_review_before" != '[]' ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(draft_id) FROM commerce.local_installment_review_submissions' commerce_restore)" == 0 ]]
 installment_decision_query="SELECT coalesce(jsonb_agg(jsonb_build_array(draft_id,decision,reason,decided_at) ORDER BY draft_id)::text,'[]') FROM commerce.local_installment_review_decisions"
 installment_decision_before="$(psql -XAtqc "$installment_decision_query" commerce)"
 installment_decision_after="$(psql -XAtqc "$installment_decision_query" commerce_restore)"
 [[ "$installment_decision_before" == "$installment_decision_after" && "$installment_decision_before" != '[]' ]]
 [[ "$(PGUSER=commerce_runtime psql -XAtqc 'SELECT count(draft_id) FROM commerce.local_installment_review_decisions' commerce_restore)" == 0 ]]
 echo "PASS: local restore preserved tenant/offer/draft/review/movement/subscription/theme/cart/order/fulfillment/return counts ($after), active public theme and RLS denial"
fi
