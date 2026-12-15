-- Strictly additive, zero-downtime migration for:
-- 1. Independent carrier/logistics damage claims on public.contract_amount_items
--    (nullable contract_id + nullable party_id, own_entity_id, deal_id, fulfillment_line_id + owner guard).
-- 2. First-class 'partial_receipt' receipt_status on pacta.fulfillment_lines (when pacta schema is present).

ALTER TABLE "contract_amount_items" ALTER COLUMN "contract_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD COLUMN IF NOT EXISTS "party_id" text REFERENCES "parties"("id");
--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD COLUMN IF NOT EXISTS "own_entity_id" text REFERENCES "own_entities"("id");
--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD COLUMN IF NOT EXISTS "deal_id" text REFERENCES "trade_deals"("id");
--> statement-breakpoint
ALTER TABLE "contract_amount_items" ADD COLUMN IF NOT EXISTS "fulfillment_line_id" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contract_amount_items_party" ON "contract_amount_items" USING btree ("party_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contract_amount_items_deal" ON "contract_amount_items" USING btree ("deal_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_contract_amount_items_fulfillment_line" ON "contract_amount_items" USING btree ("fulfillment_line_id");
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_contract_amount_items_owner'
      AND conrelid = 'public.contract_amount_items'::regclass
  ) THEN
    ALTER TABLE "contract_amount_items"
      ADD CONSTRAINT "chk_contract_amount_items_owner"
      CHECK ("contract_id" IS NOT NULL OR "party_id" IS NOT NULL);
  END IF;
END $$;
--> statement-breakpoint
DO $$
DECLARE
  v_con record;
BEGIN
  IF to_regclass('pacta.fulfillment_lines') IS NOT NULL THEN
    FOR v_con IN
      SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
      FROM pg_constraint c
      WHERE c.conrelid = 'pacta.fulfillment_lines'::regclass
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) LIKE '%receipt_status%'
        AND pg_get_constraintdef(c.oid) NOT LIKE '%partial_receipt%'
    LOOP
      EXECUTE format('ALTER TABLE pacta.fulfillment_lines DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c
      WHERE c.conrelid = 'pacta.fulfillment_lines'::regclass
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) LIKE '%receipt_status%'
        AND pg_get_constraintdef(c.oid) LIKE '%partial_receipt%'
    ) THEN
      ALTER TABLE pacta.fulfillment_lines
        ADD CONSTRAINT chk_pacta_fulfillment_lines_receipt_status
        CHECK (receipt_status IN ('pending_receipt', 'received', 'partial_receipt', 'partial_return', 'rejected', 'received_with_variance'));
    END IF;
  END IF;
END $$;
