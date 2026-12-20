BEGIN;
-- Do not infer the pricing revision of older, already saved drafts.
ALTER TABLE commerce.local_installment_drafts ADD COLUMN cash_price_revision uuid;
CREATE FUNCTION commerce.bind_installment_price_revision()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE observed uuid;
BEGIN
 SELECT k.price_revision INTO observed FROM commerce.skus k
 WHERE k.tenant_id=NEW.tenant_id AND k.store_id=NEW.store_id AND k.id=NEW.sku_id
  AND k.active AND k.cash_irr=NEW.cash_irr;
 IF NOT FOUND THEN RAISE SQLSTATE 'PC047'; END IF;
 NEW.cash_price_revision:=observed;
 RETURN NEW;
END $$;
CREATE TRIGGER bind_installment_price_revision BEFORE INSERT ON commerce.local_installment_drafts
 FOR EACH ROW EXECUTE FUNCTION commerce.bind_installment_price_revision();
REVOKE EXECUTE ON FUNCTION commerce.bind_installment_price_revision() FROM PUBLIC;
CREATE OR REPLACE FUNCTION commerce.validate_installment_review_submission()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext(NEW.store_id::text));
 IF NOT EXISTS(
  SELECT 1 FROM commerce.local_installment_drafts d
  JOIN commerce.skus k ON k.id=d.sku_id AND k.tenant_id=d.tenant_id AND k.store_id=d.store_id
  JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
  WHERE d.tenant_id=NEW.tenant_id AND d.store_id=NEW.store_id AND d.id=NEW.draft_id
   AND k.active AND k.cash_irr=d.cash_irr AND k.price_revision=d.cash_price_revision AND o.state<>'archived'
   AND NOT EXISTS(SELECT 1 FROM commerce.local_installment_drafts newer
    WHERE newer.tenant_id=d.tenant_id AND newer.store_id=d.store_id AND newer.sku_id=d.sku_id AND newer.version>d.version)
 ) THEN RAISE SQLSTATE 'PC039'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION commerce.validate_installment_review_decision()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('local-installment-draft'),hashtext(NEW.store_id::text));
 IF NOT EXISTS(
  SELECT 1 FROM commerce.local_installment_drafts d
  JOIN commerce.skus k ON k.id=d.sku_id AND k.tenant_id=d.tenant_id AND k.store_id=d.store_id
  JOIN commerce.offers o ON o.id=k.offer_id AND o.tenant_id=k.tenant_id AND o.store_id=k.store_id
  WHERE d.tenant_id=NEW.tenant_id AND d.store_id=NEW.store_id AND d.id=NEW.draft_id
   AND k.active AND k.cash_irr=d.cash_irr AND k.price_revision=d.cash_price_revision AND o.state<>'archived'
   AND NOT EXISTS(SELECT 1 FROM commerce.local_installment_drafts n
    WHERE n.tenant_id=d.tenant_id AND n.store_id=d.store_id AND n.sku_id=d.sku_id AND n.version>d.version)
 ) THEN RAISE SQLSTATE 'PC040'; END IF;
 RETURN NEW;
END $$;
COMMIT;
