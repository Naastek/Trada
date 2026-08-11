ALTER TABLE "trade_deals" ADD COLUMN "customer_party_id" text;--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "trade_deals_customer_party_id_parties_id_fk" FOREIGN KEY ("customer_party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_trade_deals_customer" ON "trade_deals" USING btree ("customer_party_id");