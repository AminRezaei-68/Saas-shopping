BEGIN;
CREATE TABLE commerce.local_sku_package_weights (
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 sku_id uuid NOT NULL,
 weight_g integer CHECK(weight_g BETWEEN 1 AND 100000),
 revision uuid NOT NULL,
 PRIMARY KEY(tenant_id,store_id,sku_id),
 FOREIGN KEY(tenant_id,store_id,sku_id) REFERENCES commerce.skus(tenant_id,store_id,id)
);
ALTER TABLE commerce.local_sku_package_weights ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_sku_package_weights FORCE ROW LEVEL SECURITY;
CREATE POLICY package_weight_seller_read ON commerce.local_sku_package_weights FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY package_weight_seller_insert ON commerce.local_sku_package_weights FOR INSERT TO commerce_runtime
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY package_weight_seller_update ON commerce.local_sku_package_weights FOR UPDATE TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']))
 WITH CHECK(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager']));
CREATE POLICY package_weight_checkout_read ON commerce.local_sku_package_weights FOR SELECT TO commerce_checkout_processor USING(true);
GRANT SELECT, INSERT ON commerce.local_sku_package_weights TO commerce_runtime;
GRANT UPDATE(weight_g,revision) ON commerce.local_sku_package_weights TO commerce_runtime;
GRANT SELECT(tenant_id,store_id,sku_id,weight_g) ON commerce.local_sku_package_weights TO commerce_checkout_processor;

ALTER TABLE commerce.checkout_drafts ADD COLUMN package_weight_g integer CHECK(package_weight_g BETWEEN 1 AND 100000);
CREATE FUNCTION commerce.capture_checkout_package_weight()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 SELECT w.weight_g INTO NEW.package_weight_g FROM commerce.local_sku_package_weights w
 WHERE w.tenant_id=NEW.tenant_id AND w.store_id=NEW.store_id AND w.sku_id=NEW.sku_id;
 RETURN NEW;
END $$;
CREATE TRIGGER checkout_package_weight BEFORE INSERT ON commerce.checkout_drafts
 FOR EACH ROW EXECUTE FUNCTION commerce.capture_checkout_package_weight();

CREATE FUNCTION commerce.capture_cart_package_weight()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE known integer; grams bigint;
BEGIN
 SELECT count(d.package_weight_g),sum(d.package_weight_g::bigint*d.quantity) INTO known,grams
 FROM jsonb_array_elements(NEW.receipt->'lines') i(v)
 JOIN commerce.checkout_drafts d ON d.id=(i.v->>'draftId')::uuid
   AND d.tenant_id=NEW.tenant_id AND d.store_id=NEW.store_id AND d.guest_hash=NEW.guest_hash;
 IF known>0 AND known=jsonb_array_length(NEW.receipt->'lines') THEN
  NEW.receipt:=NEW.receipt || jsonb_build_object('packageWeightGrams',grams);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cart_package_weight BEFORE INSERT ON commerce.local_cart_receipts
 FOR EACH ROW EXECUTE FUNCTION commerce.capture_cart_package_weight();
COMMIT;
