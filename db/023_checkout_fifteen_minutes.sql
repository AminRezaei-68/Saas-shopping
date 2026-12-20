BEGIN;
CREATE OR REPLACE FUNCTION commerce.reserve_local_checkout(shop text,product text,guest text,idempotency uuid,qty integer,expected bigint,wanted_sku uuid)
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
  IF prior.product_slug<>product OR prior.quantity<>qty OR prior.offer_cash_irr<>expected OR prior.requested_sku_id IS DISTINCT FROM wanted_sku THEN
   RETURN QUERY SELECT 'conflict',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN;
  END IF;
  RETURN QUERY SELECT 'replayed',prior.id,(CASE WHEN prior.expires_at<=clock_timestamp() THEN 'expired' ELSE prior.state END),prior.offer_cash_irr,prior.quantity,prior.expires_at;RETURN;
 END IF;
 SELECT k.id,k.cash_irr,CASE WHEN wanted_sku IS NULL THEN o.title ELSE o.title || ' • ' || k.label END AS title INTO item FROM commerce.offers o JOIN commerce.skus k
 ON k.tenant_id=o.tenant_id AND k.store_id=o.store_id AND k.offer_id=o.id
 WHERE o.tenant_id=shoprow.tenant_id AND o.store_id=shoprow.id AND o.slug=product AND (wanted_sku IS NULL OR k.id=wanted_sku) ORDER BY k.cash_irr,k.id LIMIT 1;
 IF NOT FOUND THEN RETURN QUERY SELECT 'missing',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 IF item.cash_irr<>expected THEN RETURN QUERY SELECT 'price_changed',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 UPDATE commerce.stock_balances b SET reserved=b.reserved+qty
 WHERE b.tenant_id=shoprow.tenant_id AND b.store_id=shoprow.id AND b.sku_id=item.id AND b.on_hand-b.reserved>=qty;
 IF NOT FOUND THEN RETURN QUERY SELECT 'unavailable',null::uuid,null::text,null::bigint,null::integer,null::timestamptz; RETURN; END IF;
 INSERT INTO commerce.checkout_drafts(tenant_id,store_id,sku_id,guest_hash,request_id,product_slug,title_snapshot,offer_cash_irr,quantity,expires_at,requested_sku_id)
 VALUES(shoprow.tenant_id,shoprow.id,item.id,guest,idempotency,product,item.title,item.cash_irr,qty,statement_timestamp()+interval '15 minutes',wanted_sku)
 RETURNING * INTO saved;
 RETURN QUERY SELECT 'created',saved.id,saved.state,saved.offer_cash_irr,saved.quantity,saved.expires_at;
END $$;
COMMIT;
