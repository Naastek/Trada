ALTER TABLE "customer_dcs" ADD COLUMN IF NOT EXISTS "demand_split_ratio" numeric(5,2) NOT NULL DEFAULT 0;
