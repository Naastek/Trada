CREATE TABLE "user_responsible_customers" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_responsible_customers_user_id_customer_id_unique" UNIQUE("user_id","customer_id")
);
--> statement-breakpoint
ALTER TABLE "user_default_managed_customers" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD COLUMN "default_customer_selection_configured" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_responsible_customers" ADD CONSTRAINT "user_responsible_customers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_responsible_customers" ADD CONSTRAINT "user_responsible_customers_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_user_responsible_customers_user" ON "user_responsible_customers" USING btree ("user_id","sort_order");