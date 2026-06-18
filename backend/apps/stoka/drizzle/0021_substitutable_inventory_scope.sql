ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "is_substitutable" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_customer_scopes" (
  "id" text PRIMARY KEY,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "customer_id" text NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("user_id", "customer_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_preferences" (
  "user_id" text PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "default_customer_id" text REFERENCES "customers"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_user_customer_scopes_user"
  ON "user_customer_scopes" ("user_id", "customer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_user_preferences_default_customer"
  ON "user_preferences" ("default_customer_id");
