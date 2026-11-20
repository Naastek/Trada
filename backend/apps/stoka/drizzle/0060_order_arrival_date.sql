DROP INDEX "idx_actual_pickups_posted_product_wh_date";--> statement-breakpoint
ALTER TABLE "actual_pickups" ALTER COLUMN "outbound_date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "actual_pickups" ADD COLUMN "arrival_date" date;--> statement-breakpoint
CREATE INDEX "idx_actual_pickups_posted_product_wh_arrival" ON "actual_pickups" USING btree ("product_id","warehouse_id","arrival_date") WHERE "actual_pickups"."status" = 'posted';