BEGIN;
ALTER TABLE commerce.offers ADD COLUMN revision uuid NOT NULL DEFAULT gen_random_uuid();

ALTER POLICY offer_staff_edit ON commerce.offers
 USING(state='draft' AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']))
 WITH CHECK(state='draft' AND commerce.can_access(tenant_id,store_id,ARRAY['owner','manager','content']));
GRANT UPDATE(category_id) ON commerce.offers TO commerce_runtime;

-- A state transition also invalidates a form open before moderation.
CREATE FUNCTION commerce.bump_offer_revision() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 NEW.revision := gen_random_uuid();
 RETURN NEW;
END
$$;
CREATE TRIGGER offer_revision BEFORE UPDATE OF title,search_title,description,category_id,state
 ON commerce.offers FOR EACH ROW EXECUTE FUNCTION commerce.bump_offer_revision();
REVOKE EXECUTE ON FUNCTION commerce.bump_offer_revision() FROM PUBLIC;
COMMIT;
