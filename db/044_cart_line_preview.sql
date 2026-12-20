BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.preview_cart_lines(shop text,items jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH safe_input AS (
  SELECT CASE WHEN jsonb_typeof(items)='array'
   THEN CASE WHEN jsonb_array_length(items) BETWEEN 1 AND 8 THEN items ELSE '[]'::jsonb END
   ELSE '[]'::jsonb END AS entries
 ), chosen_store AS (
  SELECT s.id,s.tenant_id FROM commerce.stores s WHERE s.slug=shop AND s.published
 ), requested AS (
  SELECT v,pos FROM safe_input CROSS JOIN LATERAL jsonb_array_elements(entries) WITH ORDINALITY AS i(v,pos)
  WHERE jsonb_typeof(v)='object' AND v->>'product' ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
   AND (NOT v ? 'skuId' OR v->>'skuId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
   AND v->>'quantity' ~ '^([1-9]|10)$' AND v->>'expectedCashIrr' ~ '^(0|[1-9][0-9]{0,18})$'
 ), preview AS (
  SELECT i.pos,jsonb_strip_nulls(jsonb_build_object(
   'product',i.v->>'product','skuId',i.v->>'skuId',
   'status',CASE WHEN k.id IS NULL THEN 'missing'
    WHEN k.cash_irr::text<>i.v->>'expectedCashIrr' THEN 'price_changed'
    WHEN NOT coalesce(b.on_hand-b.reserved >= (i.v->>'quantity')::int,false) THEN 'unavailable'
    ELSE 'available' END,
   'currentCashIrr',CASE WHEN k.cash_irr::text<>i.v->>'expectedCashIrr' THEN k.cash_irr::text END)) AS line
  FROM chosen_store s CROSS JOIN requested i
  LEFT JOIN LATERAL (
   SELECT sk.id,sk.cash_irr FROM commerce.offers o JOIN commerce.skus sk
    ON sk.tenant_id=o.tenant_id AND sk.store_id=o.store_id AND sk.offer_id=o.id
   WHERE o.tenant_id=s.tenant_id AND o.store_id=s.id AND o.state='published' AND sk.active
    AND o.slug=i.v->>'product' AND (NOT i.v ? 'skuId' OR sk.id::text=i.v->>'skuId')
   ORDER BY sk.cash_irr,sk.id LIMIT 1
  ) k ON true LEFT JOIN commerce.stock_balances b ON b.tenant_id=s.tenant_id AND b.store_id=s.id AND b.sku_id=k.id
 )
 SELECT CASE WHEN (SELECT count(*) FROM requested)=0 OR
       (SELECT count(*) FROM requested)<>(SELECT jsonb_array_length(entries) FROM safe_input)
       THEN jsonb_build_object('code','invalid')
      WHEN NOT EXISTS(SELECT 1 FROM chosen_store) THEN jsonb_build_object('code','missing')
      ELSE jsonb_build_object('lines',(SELECT jsonb_agg(line ORDER BY pos) FROM preview)) END
$$;
ALTER FUNCTION commerce.preview_cart_lines(text,jsonb) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.preview_cart_lines(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.preview_cart_lines(text,jsonb) TO commerce_runtime;
COMMIT;
