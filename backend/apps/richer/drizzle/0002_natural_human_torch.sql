CREATE TABLE "idempotency_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"operation" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_auth_user_id" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"resource_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_idempotency_requests_operation_key" ON "idempotency_requests" USING btree ("operation","idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_idempotency_requests_actor" ON "idempotency_requests" USING btree ("actor_auth_user_id","created_at");