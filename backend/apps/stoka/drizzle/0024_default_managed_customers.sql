CREATE TABLE IF NOT EXISTS "user_default_managed_customers" (
  "id" text PRIMARY KEY,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "customer_id" text NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "user_default_managed_customers_user_customer_unique" UNIQUE("user_id", "customer_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_user_default_managed_customers_user"
  ON "user_default_managed_customers" ("user_id", "customer_id");
