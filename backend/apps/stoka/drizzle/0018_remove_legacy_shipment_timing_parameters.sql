ALTER TABLE "shipments" DROP COLUMN IF EXISTS "production_days";--> statement-breakpoint
ALTER TABLE "shipments" DROP COLUMN IF EXISTS "ocean_days";--> statement-breakpoint
DELETE FROM "parameters"
WHERE "key" IN (
  'production_days',
  'ocean_days',
  'use_business_days_for_clearance'
);
