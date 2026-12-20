BEGIN;
ALTER TABLE commerce.local_cart_receipts ADD UNIQUE(tenant_id,store_id,id);
CREATE TABLE commerce.local_orders (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 cart_id uuid NOT NULL UNIQUE,
 payment_state text NOT NULL DEFAULT 'disabled' CHECK(payment_state='disabled'),
 item_snapshot jsonb NOT NULL CHECK(jsonb_typeof(item_snapshot)='array' AND jsonb_array_length(item_snapshot) BETWEEN 1 AND 8),
 goods_subtotal_irr numeric(22,0) NOT NULL CHECK(goods_subtotal_irr>=0),
 hold_expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,store_id,cart_id) REFERENCES commerce.local_cart_receipts(tenant_id,store_id,id)
);
CREATE INDEX local_order_store_recent ON commerce.local_orders(tenant_id,store_id,created_at DESC,id);
ALTER TABLE commerce.local_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY local_order_processor ON commerce.local_orders TO commerce_checkout_processor USING(true) WITH CHECK(true);
CREATE POLICY local_order_staff ON commerce.local_orders FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','sales','finance']));
GRANT SELECT, INSERT ON commerce.local_orders TO commerce_checkout_processor;
GRANT SELECT(id,tenant_id,store_id,payment_state,item_snapshot,goods_subtotal_irr,hold_expires_at,created_at) ON commerce.local_orders TO commerce_runtime;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.register_local_order(shop text,guest text,cart uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source commerce.local_cart_receipts%ROWTYPE; saved commerce.local_orders%ROWTYPE;
 items jsonb; valid_holds boolean; was_created boolean:=false;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR cart IS NULL THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT r.* INTO source FROM commerce.local_cart_receipts r JOIN commerce.stores s
  ON s.id=r.store_id AND s.tenant_id=r.tenant_id
  WHERE r.id=cart AND r.guest_hash=guest AND s.slug=shop;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 PERFORM pg_advisory_xact_lock(hashtext('local-order'),hashtext(cart::text));
 SELECT o.* INTO saved FROM commerce.local_orders o WHERE o.cart_id=cart;
 IF NOT FOUND THEN
  IF source.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('code','expired'); END IF;
  SELECT jsonb_agg(jsonb_build_object('product',d.product_slug,'title',d.title_snapshot,
     'quantity',d.quantity,'cashIrr',d.offer_cash_irr::text) ORDER BY d.product_slug),
     bool_and(d.state='held' AND d.expires_at>clock_timestamp())
    INTO items,valid_holds FROM commerce.checkout_drafts d
   JOIN jsonb_array_elements(source.receipt->'lines') i(v) ON d.id=(v->>'draftId')::uuid
   WHERE d.tenant_id=source.tenant_id AND d.store_id=source.store_id AND d.guest_hash=guest;
  IF valid_holds IS DISTINCT FROM true OR jsonb_array_length(items)<>jsonb_array_length(source.receipt->'lines')
   THEN RETURN jsonb_build_object('code','expired'); END IF;
  INSERT INTO commerce.local_orders(id,tenant_id,store_id,cart_id,item_snapshot,goods_subtotal_irr,hold_expires_at)
   SELECT gen_random_uuid(),source.tenant_id,source.store_id,cart,items,(source.receipt->>'totalIrr')::numeric,source.expires_at
   WHERE source.expires_at>clock_timestamp() RETURNING * INTO saved;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','expired'); END IF;
  was_created:=true;
 END IF;
 RETURN jsonb_build_object('code',CASE WHEN was_created THEN 'created' ELSE 'replayed' END,'id',saved.id,
    'reservationStatus',CASE WHEN saved.hold_expires_at>clock_timestamp() THEN 'held' ELSE 'expired' END,
    'goodsSubtotalIrr',saved.goods_subtotal_irr::text,'paymentEnabled',false,'fulfillmentEnabled',false,
    'holdExpiresAt',saved.hold_expires_at,'createdAt',saved.created_at,'items',saved.item_snapshot);
END $$;
ALTER FUNCTION commerce.register_local_order(text,text,uuid) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.register_local_order(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.register_local_order(text,text,uuid) TO commerce_runtime;
COMMIT;
