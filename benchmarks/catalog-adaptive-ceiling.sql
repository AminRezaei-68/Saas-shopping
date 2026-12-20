-- Benchmark-only adaptive dispatch; default storefront behavior is untouched.
BEGIN;
GRANT CREATE ON SCHEMA commerce TO commerce_public_reader;
CREATE FUNCTION commerce.benchmark_ceiling_has_many(shop text, ceiling bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(
  SELECT 1 FROM commerce.stores s
  JOIN commerce.skus k ON k.tenant_id=s.tenant_id AND k.store_id=s.id
  WHERE s.slug=shop AND k.active AND k.cash_irr<=ceiling
  OFFSET 1536 LIMIT 1
 )
$$;
ALTER FUNCTION commerce.benchmark_ceiling_has_many(text,bigint) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_ceiling_has_many(text,bigint) FROM PUBLIC;
CREATE FUNCTION commerce.benchmark_adaptive_ceiling(shop text,needle text,ordering text,ceiling bigint,pg integer,category text)
RETURNS TABLE(slug text,title text,description text,cash_irr bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF commerce.benchmark_ceiling_has_many(shop,ceiling) THEN
  RETURN QUERY SELECT * FROM commerce.public_catalog_page(shop,needle,ordering,NULL,ceiling,pg,category);
 ELSE
  RETURN QUERY SELECT * FROM commerce.public_catalog_bounded_price(shop,needle,ordering,0,ceiling,pg,category);
 END IF;
END
$$;
ALTER FUNCTION commerce.benchmark_adaptive_ceiling(text,text,text,bigint,integer,text) OWNER TO commerce_public_reader;
REVOKE EXECUTE ON FUNCTION commerce.benchmark_adaptive_ceiling(text,text,text,bigint,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION commerce.benchmark_adaptive_ceiling(text,text,text,bigint,integer,text) TO commerce_runtime;
REVOKE CREATE ON SCHEMA commerce FROM commerce_public_reader;
COMMIT;
