CREATE TABLE IF NOT EXISTS "planning_customer_settings" (
  "customer_id" text PRIMARY KEY REFERENCES "public"."customers"("id") ON DELETE cascade,
  "sort_order" integer NOT NULL,
  "updated_by" text REFERENCES "public"."users"("id"),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_planning_customer_settings_sort" CHECK ("sort_order" >= 0)
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_planning_customer_settings_sort"
  ON "planning_customer_settings" ("sort_order", "customer_id");
