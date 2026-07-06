CREATE TABLE IF NOT EXISTS "user_permission_overrides" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"permission_key" text NOT NULL,
	"effect" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_permission_overrides_user_id_permission_key_unique" UNIQUE("user_id","permission_key"),
	CONSTRAINT "chk_user_permission_overrides_effect" CHECK ("user_permission_overrides"."effect" in ('allow', 'deny'))
);
--> statement-breakpoint
ALTER TABLE "user_permission_overrides" ADD CONSTRAINT "user_permission_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_user_permission_overrides_user" ON "user_permission_overrides" USING btree ("user_id","permission_key");
