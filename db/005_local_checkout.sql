BEGIN;
CREATE TABLE commerce.checkout_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, store_id uuid NOT NULL, sku_id uuid NOT NULL,
 guest_hash text NOT NULL CHECK(guest_hash ~ '^[0-9a-f]{64}$'), request_id uuid NOT NULL,
 product_slug text NOT NULL, title_snapshot text NOT NULL, offer_cash_irr bigint NOT NULL CHECK(offer_cash_irr>=0),
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 10),
 state text NOT NULL DEFAULT 'held' CHECK (state IN ('held','expired')),
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 UNIQUE(store_id,guest_hash,request_id),
 FOREIGN KEY(tenant_id,store_id,sku_id) REFERENCES commerce.skus(tenant_id,store_id,id)
);
CREATE INDEX draft_expiry ON commerce.checkout_drafts(expires_at,id) WHERE state='held';
ALTER TABLE commerce.checkout_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.checkout_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY draft_processor ON commerce.checkout_drafts TO commerce_checkout_processor USING(true) WITH CHECK(true);
ALTER POLICY tenant_public_active ON commerce.tenants TO commerce_public_reader,commerce_checkout_processor;
ALTER POLICY store_public_published ON commerce.stores TO commerce_public_reader,commerce_checkout_processor;
ALTER POLICY offer_public_published ON commerce.offers TO commerce_public_reader,commerce_checkout_processor;
ALTER POLICY sku_public_active ON commerce.skus TO commerce_public_reader,commerce_checkout_processor;
CREATE POLICY balance_checkout ON commerce.stock_balances TO commerce_checkout_processor USING(true) WITH CHECK(true);
GRANT USAGE,CREATE ON SCHEMA commerce TO commerce_checkout_processor;
GRANT SELECT(id,state) ON commerce.tenants TO commerce_checkout_processor;
GRANT SELECT(id,tenant_id,slug,published) ON commerce.stores TO commerce_checkout_processor;
GRANT SELECT(id,tenant_id,store_id,slug,title,state) ON commerce.offers TO commerce_checkout_processor;
GRANT SELECT(id,tenant_id,store_id,offer_id,cash_irr,active) ON commerce.skus TO commerce_checkout_processor;
GRANT SELECT ON commerce.stock_balances,commerce.checkout_drafts TO commerce_checkout_processor;
GRANT UPDATE(reserved) ON commerce.stock_balances TO commerce_checkout_processor;
GRANT UPDATE(state), INSERT ON commerce.checkout_drafts TO commerce_checkout_processor;
CREATE FUNCTION commerce.reserve_local_checkout(shop text,product text,guest text,idempotency uuid,qty integer,expected bigint)
RETURNS TABLE(code text,draft_id uuid,state text,cash_irr bigint,quantity integer,expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE shoprow record; item record; prior commerce.checkout_drafts%ROWTYPE; saved commerce.checkout_drafts%ROWTYPE;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR qty IS NULL OR qty NOT BETWEEN 1 AND 10 OR expected IS NULL OR expected < 0 OR idempotency IS NULL THEN
  RETURN QUERY SELECT 'invalid',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN;
 END IF;
 SELECT s.id,s.tenant_id INTO shoprow FROM commerce.stores s WHERE s.slug=shop;
 IF NOT FOUND THEN RETURN QUERY SELECT 'missing',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(shoprow.id::text || guest || idempotency::text,0));
 SELECT d.* INTO prior FROM commerce.checkout_drafts d WHERE d.store_id=shoprow.id AND d.guest_hash=guest AND d.request_id=idempotency;
 IF FOUND THEN
  IF prior.product_slug<>product OR prior.quantity<>qty OR prior.offer_cash_irr<>expected THEN
   RETURN QUERY SELECT 'conflict',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN;
  END IF;
  RETURN QUERY SELECT 'replayed',prior.id,(CASE WHEN prior.expires_at<=clock_timestamp() THEN 'expired' ELSE prior.state END),prior.offer_cash_irr,prior.quantity,prior.expires_at;RETURN;
 END IF;
 SELECT k.id,k.cash_irr,o.title INTO item FROM commerce.offers o JOIN commerce.skus k
 ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
 WHERE o.tenant_id=shoprow.tenant_id AND o.store_id=shoprow.id AND o.slug=product ORDER BY k.cash_irr,k.id LIMIT 1;
 IF NOT FOUND THEN RETURN QUERY SELECT 'missing',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 IF item.cash_irr<>expected THEN RETURN QUERY SELECT 'price_changed',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 UPDATE commerce.stock_balances b SET reserved=b.reserved+qty
 WHERE b.tenant_id=shoprow.tenant_id AND b.store_id=shoprow.id AND b.sku_id=item.id AND b.on_hand-b.reserved>=qty;
 IF NOT FOUND THEN RETURN QUERY SELECT 'unavailable',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 INSERT INTO commerce.checkout_drafts(tenant_id,store_id,sku_id,guest_hash,request_id,product_slug,title_snapshot,offer_cash_irr,quantity,expires_at)
 VALUES(shoprow.tenant_id,shoprow.id,item.id,guest,idempotency,product,item.title,item.cash_irr,qty,clock_timestamp()+interval '10 minutes')
 RETURNING * INTO saved;
 RETURN QUERY SELECT 'created',saved.id,saved.state,saved.offer_cash_irr,saved.quantity,saved.expires_at;
END $$;
CREATE FUNCTION commerce.expire_local_checkout(batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE candidate record; released integer:=0;
BEGIN
 FOR candidate IN SELECT d.id,d.tenant_id,d.store_id,d.sku_id,d.quantity
 FROM commerce.checkout_drafts d WHERE d.state='held' AND d.expires_at<=clock_timestamp()
 ORDER BY d.tenant_id,d.store_id,d.sku_id,d.expires_at,d.id LIMIT least(greatest(coalesce(batch,0),0),100) FOR UPDATE SKIP LOCKED
 LOOP
  UPDATE commerce.stock_balances b SET reserved=b.reserved-candidate.quantity
  WHERE b.tenant_id=candidate.tenant_id AND b.store_id=candidate.store_id AND b.sku_id=candidate.sku_id AND b.reserved>=candidate.quantity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reservation ledger invariant failed'; END IF;
  UPDATE commerce.checkout_drafts SET state='expired' WHERE id=candidate.id AND state='held';
  released:=released+1;
 END LOOP;
 RETURN released;
END $$;
ALTER FUNCTION commerce.reserve_local_checkout(text,text,text,uuid,integer,bigint) OWNER TO commerce_checkout_processor;
ALTER FUNCTION commerce.expire_local_checkout(integer) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.reserve_local_checkout(text,text,text,uuid,integer,bigint),commerce.expire_local_checkout(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.reserve_local_checkout(text,text,text,uuid,integer,bigint),commerce.expire_local_checkout(integer) TO commerce_runtime;
COMMIT;
