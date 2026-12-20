BEGIN;
ALTER TABLE commerce.skus ADD COLUMN barcode text
 CHECK(barcode IS NULL OR barcode ~ '^[0-9]{3,24}$');
CREATE UNIQUE INDEX sku_barcode_store_unique ON commerce.skus(tenant_id,store_id,barcode) WHERE barcode IS NOT NULL;
-- Existing public-reader and checkout grants are column-scoped; neither receives barcode access.
COMMIT;
