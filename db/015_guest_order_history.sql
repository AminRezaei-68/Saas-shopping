BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.guest_local_orders(shop text,guest text)
RETURNS TABLE(id uuid, reservation_status text, goods_subtotal_irr text, created_at timestamptz, items jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT o.id,CASE WHEN o.cancelled_at IS NOT NULL THEN 'cancelled'
                  WHEN o.hold_expires_at<=statement_timestamp() THEN 'expired' ELSE 'held' END,
        o.goods_subtotal_irr::text,o.created_at,o.item_snapshot
 FROM commerce.stores s
 JOIN commerce.local_cart_receipts r ON r.tenant_id=s.tenant_id AND r.store_id=s.id
 JOIN commerce.local_orders o ON o.tenant_id=r.tenant_id AND o.store_id=r.store_id AND o.cart_id=r.id
 WHERE s.slug=shop AND guest ~ '^[0-9a-f]{64}$' AND r.guest_hash=guest
 ORDER BY o.created_at DESC,o.id DESC LIMIT 25
$$;
ALTER FUNCTION commerce.guest_local_orders(text,text) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.guest_local_orders(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.guest_local_orders(text,text) TO commerce_runtime;
COMMIT;
