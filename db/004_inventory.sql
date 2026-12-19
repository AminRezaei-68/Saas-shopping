BEGIN;
CREATE TABLE commerce.stock_movements (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, store_id uuid NOT NULL, sku_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES commerce.identities(id),
 request_key uuid NOT NULL, delta integer NOT NULL CHECK(delta<>0 AND delta BETWEEN -1000000 AND 1000000),
 reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 160),
 resulting_on_hand integer NOT NULL CHECK(resulting_on_hand>=0),
 resulting_reserved integer NOT NULL CHECK(resulting_reserved>=0 AND resulting_reserved<=resulting_on_hand),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,store_id,sku_id,request_key),
 FOREIGN KEY(tenant_id,store_id,sku_id) REFERENCES commerce.skus(tenant_id,store_id,id)
);
CREATE INDEX stock_movement_scope ON commerce.stock_movements(tenant_id,store_id,sku_id,created_at,id);
ALTER TABLE commerce.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_movement_staff_read ON commerce.stock_movements FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','inventory']));
CREATE POLICY stock_movement_staff_write ON commerce.stock_movements FOR INSERT TO commerce_runtime
 WITH CHECK(actor_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','inventory']));
CREATE POLICY stock_staff_adjust ON commerce.stock_balances FOR UPDATE TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','inventory']))
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','inventory']));
GRANT UPDATE(on_hand) ON commerce.stock_balances TO commerce_runtime;
GRANT SELECT,INSERT ON commerce.stock_movements TO commerce_runtime;
COMMIT;
