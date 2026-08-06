CREATE TABLE "audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"action" text NOT NULL,
	"actor_auth_user_id" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "richer_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"auth_user_id" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "richer_profiles_auth_user_id_unique" UNIQUE("auth_user_id"),
	CONSTRAINT "chk_richer_profiles_role" CHECK ("richer_profiles"."role" in ('admin', 'finance', 'sales')),
	CONSTRAINT "chk_richer_profiles_status" CHECK ("richer_profiles"."status" in ('active', 'inactive'))
);
