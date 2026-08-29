CREATE TABLE "business_portfolios" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_group_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_auth_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_business_portfolios_status" CHECK ("business_portfolios"."status" in ('active', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "trade_deals" ADD COLUMN "business_portfolio_id" text;--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "chk_trade_deals_portfolio_requires_group" CHECK ("trade_deals"."business_portfolio_id" is null or "trade_deals"."customer_group_id" is not null);--> statement-breakpoint
ALTER TABLE "business_portfolios" ADD CONSTRAINT "business_portfolios_customer_group_id_customer_groups_id_fk" FOREIGN KEY ("customer_group_id") REFERENCES "public"."customer_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_business_portfolios_group_name" ON "business_portfolios" USING btree ("customer_group_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_business_portfolios_group_id" ON "business_portfolios" USING btree ("customer_group_id","id");--> statement-breakpoint
CREATE INDEX "idx_business_portfolios_customer_group" ON "business_portfolios" USING btree ("customer_group_id");--> statement-breakpoint
WITH "legacy_portfolio_categories" AS (
	SELECT DISTINCT "trade_deals"."customer_group_id", "trade_deals"."category_id", "categories"."name" AS "category_name"
	FROM "trade_deals"
	INNER JOIN "categories" ON "categories"."id" = "trade_deals"."category_id"
	WHERE "trade_deals"."customer_group_id" IS NOT NULL
), "legacy_portfolio_candidates" AS (
	SELECT
		"customer_group_id",
		"category_id",
		CASE
			WHEN count(*) OVER (PARTITION BY "customer_group_id", "category_name") > 1
				THEN "category_name" || ' (' || left("category_id", 8) || ')'
			ELSE "category_name"
		END AS "portfolio_name"
	FROM "legacy_portfolio_categories"
)
INSERT INTO "business_portfolios" ("id", "customer_group_id", "name", "created_by_auth_user_id")
SELECT
	'legacy-portfolio-' || md5("customer_group_id" || ':' || "category_id"),
	"customer_group_id",
	"portfolio_name",
	'migration:0027'
FROM "legacy_portfolio_candidates"
ON CONFLICT ("customer_group_id", "name") DO NOTHING;--> statement-breakpoint
WITH "legacy_portfolio_categories" AS (
	SELECT DISTINCT "trade_deals"."customer_group_id", "trade_deals"."category_id", "categories"."name" AS "category_name"
	FROM "trade_deals"
	INNER JOIN "categories" ON "categories"."id" = "trade_deals"."category_id"
	WHERE "trade_deals"."customer_group_id" IS NOT NULL
), "legacy_portfolio_candidates" AS (
	SELECT
		"customer_group_id",
		"category_id",
		CASE
			WHEN count(*) OVER (PARTITION BY "customer_group_id", "category_name") > 1
				THEN "category_name" || ' (' || left("category_id", 8) || ')'
			ELSE "category_name"
		END AS "portfolio_name"
	FROM "legacy_portfolio_categories"
)
UPDATE "trade_deals"
SET "business_portfolio_id" = "business_portfolios"."id"
FROM "legacy_portfolio_candidates"
INNER JOIN "business_portfolios"
	ON "business_portfolios"."customer_group_id" = "legacy_portfolio_candidates"."customer_group_id"
	AND "business_portfolios"."name" = "legacy_portfolio_candidates"."portfolio_name"
WHERE "trade_deals"."business_portfolio_id" IS NULL
	AND "trade_deals"."customer_group_id" = "legacy_portfolio_candidates"."customer_group_id"
	AND "trade_deals"."category_id" = "legacy_portfolio_candidates"."category_id";--> statement-breakpoint
ALTER TABLE "trade_deals" ADD CONSTRAINT "fk_trade_deals_business_portfolio_group" FOREIGN KEY ("customer_group_id","business_portfolio_id") REFERENCES "public"."business_portfolios"("customer_group_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_trade_deals_business_portfolio" ON "trade_deals" USING btree ("business_portfolio_id");
