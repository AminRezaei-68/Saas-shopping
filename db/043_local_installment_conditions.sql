BEGIN;
ALTER TABLE commerce.local_installment_drafts ADD COLUMN conditions jsonb NOT NULL
 DEFAULT '{"eligibility":"unset","documents":"unset","guarantee":"unset"}'::jsonb
 CHECK(
  jsonb_typeof(conditions)='object'
  AND conditions ?& ARRAY['eligibility','documents','guarantee']
  AND (conditions-ARRAY['eligibility','documents','guarantee'])='{}'::jsonb
  AND coalesce(conditions->>'eligibility' IN ('unset','manual_review'),false)
  AND coalesce(conditions->>'documents' IN ('unset','separate_review','none_in_demo'),false)
  AND coalesce(conditions->>'guarantee' IN ('unset','separate_review','none_in_demo'),false)
 );
GRANT INSERT(conditions) ON commerce.local_installment_drafts TO commerce_runtime;
COMMIT;
