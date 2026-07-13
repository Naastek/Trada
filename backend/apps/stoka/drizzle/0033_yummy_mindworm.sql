CREATE TABLE "platform_session_reauth_blocks" (
	"session_fingerprint" text PRIMARY KEY NOT NULL,
	"platform_account_id" text NOT NULL,
	"stoka_user_id" text NOT NULL,
	"restore_job_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform_session_reauth_blocks" ADD CONSTRAINT "platform_session_reauth_blocks_stoka_user_id_users_id_fk" FOREIGN KEY ("stoka_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_session_reauth_blocks" ADD CONSTRAINT "platform_session_reauth_blocks_restore_job_id_restore_jobs_id_fk" FOREIGN KEY ("restore_job_id") REFERENCES "public"."restore_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_platform_session_reauth_blocks_account" ON "platform_session_reauth_blocks" USING btree ("platform_account_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_platform_session_reauth_blocks_user" ON "platform_session_reauth_blocks" USING btree ("stoka_user_id","created_at");