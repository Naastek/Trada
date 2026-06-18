-- 0027 guessed the auto-generated names of the pre-plan_model unique constraints, but
-- Postgres truncates auto-named constraints to 63 bytes (e.g. the inline UNIQUE from 0015
-- became "coverage_period_cells_calculation_run_id_period_key_lens_ro_key"), so the DROPs
-- missed and the stale constraints survived. Look them up by their exact column sets instead.
-- @pg-mem-skip: pg-mem does not support plpgsql DO blocks; applyPgMemCompatibility rebuilds
-- these tables with the current unique constraints after all migrations.
DO $$
DECLARE
  stale_constraint record;
BEGIN
  FOR stale_constraint IN
    SELECT nsp.nspname AS schema_name, rel.relname AS table_name, con.conname AS constraint_name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = current_schema()
      AND con.contype = 'u'
      AND (
        (
          rel.relname = 'coverage_period_cells'
          AND (
            SELECT array_agg(att.attname::text ORDER BY att.attname)
            FROM pg_attribute att
            WHERE att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
          ) = ARRAY['calculation_run_id', 'lens', 'period_key', 'row_key']
        )
        OR (
          rel.relname = 'warehouse_replenishment_requirements'
          AND (
            SELECT array_agg(att.attname::text ORDER BY att.attname)
            FROM pg_attribute att
            WHERE att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
          ) = ARRAY['customer_id', 'period_start', 'product_id', 'warehouse_id']
        )
      )
  LOOP
    EXECUTE format(
      'ALTER TABLE %I.%I DROP CONSTRAINT %I',
      stale_constraint.schema_name,
      stale_constraint.table_name,
      stale_constraint.constraint_name
    );
  END LOOP;
END $$;
