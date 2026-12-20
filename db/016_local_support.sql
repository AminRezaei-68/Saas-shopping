BEGIN;
CREATE TABLE commerce.local_support_requests (
 id uuid PRIMARY KEY,
 tenant_id uuid NOT NULL,
 store_id uuid NOT NULL,
 order_id uuid NOT NULL UNIQUE,
 reason text NOT NULL CHECK(reason IN ('order_question','return_question','other')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reviewed_at timestamptz,
 reviewer_id uuid REFERENCES commerce.identities(id),
 CHECK((reviewed_at IS NULL)=(reviewer_id IS NULL)),
 FOREIGN KEY(tenant_id,store_id,order_id) REFERENCES commerce.local_orders(tenant_id,store_id,id)
);
CREATE INDEX local_support_store_recent ON commerce.local_support_requests(tenant_id,store_id,created_at DESC,id);
ALTER TABLE commerce.local_support_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE commerce.local_support_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY support_guest_processor ON commerce.local_support_requests FOR SELECT TO commerce_checkout_processor USING(true);
CREATE POLICY support_guest_create ON commerce.local_support_requests FOR INSERT TO commerce_checkout_processor
 WITH CHECK(reviewed_at IS NULL AND reviewer_id IS NULL);
CREATE POLICY support_staff_read ON commerce.local_support_requests FOR SELECT TO commerce_runtime
 USING(commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','support']));
CREATE POLICY support_staff_review ON commerce.local_support_requests FOR UPDATE TO commerce_runtime
 USING(reviewed_at IS NULL AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','support']))
 WITH CHECK(reviewed_at IS NOT NULL AND reviewer_id=commerce.actor_scope() AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','support']));
GRANT SELECT, INSERT(id,tenant_id,store_id,order_id,reason) ON commerce.local_support_requests TO commerce_checkout_processor;
GRANT SELECT(id,tenant_id,store_id,order_id,reason,created_at,reviewed_at),UPDATE(reviewed_at,reviewer_id) ON commerce.local_support_requests TO commerce_runtime;
GRANT CREATE ON SCHEMA commerce TO commerce_checkout_processor;
CREATE FUNCTION commerce.guest_local_support(shop text,guest text,target uuid,topic text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE owned record; req commerce.local_support_requests%ROWTYPE; fresh boolean:=false;
BEGIN
 IF guest IS NULL OR guest !~ '^[0-9a-f]{64}$' OR target IS NULL OR
    (topic IS NOT NULL AND topic NOT IN ('order_question','return_question','other')) THEN RETURN jsonb_build_object('code','invalid'); END IF;
 SELECT o.id,o.tenant_id,o.store_id INTO owned FROM commerce.local_orders o
 JOIN commerce.stores s ON s.id=o.store_id AND s.tenant_id=o.tenant_id
 JOIN commerce.local_cart_receipts r ON r.id=o.cart_id AND r.tenant_id=o.tenant_id AND r.store_id=o.store_id
 WHERE o.id=target AND s.slug=shop AND r.guest_hash=guest;
 IF NOT FOUND THEN RETURN jsonb_build_object('code','missing'); END IF;
 IF topic IS NOT NULL THEN
  INSERT INTO commerce.local_support_requests(id,tenant_id,store_id,order_id,reason)
   VALUES(gen_random_uuid(),owned.tenant_id,owned.store_id,owned.id,topic)
   ON CONFLICT(order_id) DO NOTHING RETURNING * INTO req;
  fresh:=FOUND;
 END IF;
 IF NOT fresh THEN
  SELECT q.* INTO req FROM commerce.local_support_requests q WHERE q.order_id=target;
  IF NOT FOUND THEN RETURN jsonb_build_object('code','empty'); END IF;
  IF topic IS NOT NULL AND topic<>req.reason THEN RETURN jsonb_build_object('code','conflict'); END IF;
 END IF;
 RETURN jsonb_build_object('code',CASE WHEN fresh THEN 'created' ELSE 'read' END,'id',req.id,'reason',req.reason,
   'status',CASE WHEN req.reviewed_at IS NULL THEN 'submitted' ELSE 'reviewed' END,'createdAt',req.created_at,'reviewedAt',req.reviewed_at);
END $$;
ALTER FUNCTION commerce.guest_local_support(text,text,uuid,text) OWNER TO commerce_checkout_processor;
REVOKE CREATE ON SCHEMA commerce FROM commerce_checkout_processor;
REVOKE EXECUTE ON FUNCTION commerce.guest_local_support(text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.guest_local_support(text,text,uuid,text) TO commerce_runtime;
COMMIT;
