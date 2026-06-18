CREATE TABLE "alerts" (
	"id" text PRIMARY KEY NOT NULL,
	"calculation_run_id" text,
	"alert_type" text NOT NULL,
	"risk_level" text NOT NULL,
	"customer_id" text,
	"dc_id" text,
	"product_id" text,
	"affected_qty_ton" numeric(12, 3),
	"affected_date" date,
	"reason" text NOT NULL,
	"suggested_action" text NOT NULL,
	"owner" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"calculation_run_id" text NOT NULL,
	"demand_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"dc_id" text NOT NULL,
	"product_id" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"source_warehouse_id" text NOT NULL,
	"target_dc_id" text NOT NULL,
	"required_date" date NOT NULL,
	"available_date" date NOT NULL,
	"allocated_qty_ton" numeric(12, 3) NOT NULL,
	"shortage_qty_ton" numeric(12, 3) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'suggested' NOT NULL,
	"adjusted_by" text,
	"adjustment_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_files" (
	"id" text PRIMARY KEY NOT NULL,
	"file_name" text NOT NULL,
	"file_path" text NOT NULL,
	"file_size_bytes" bigint DEFAULT 0 NOT NULL,
	"checksum" text,
	"backup_type" text NOT NULL,
	"status" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"message" text
);
--> statement-breakpoint
CREATE TABLE "calculation_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"triggered_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_dc_warehouse_routes" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"dc_id" text NOT NULL,
	"warehouse_id" text NOT NULL,
	"route_role" text NOT NULL,
	"priority" integer DEFAULT 1 NOT NULL,
	"transport_days" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_dc_warehouse_routes_customer_id_dc_id_warehouse_id_unique" UNIQUE("customer_id","dc_id","warehouse_id")
);
--> statement-breakpoint
CREATE TABLE "customer_dcs" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"dc_code" text NOT NULL,
	"dc_name" text NOT NULL,
	"region" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_dcs_customer_id_dc_code_unique" UNIQUE("customer_id","dc_code"),
	CONSTRAINT "customer_dcs_customer_id_id_unique" UNIQUE("customer_id","id")
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_code" text NOT NULL,
	"customer_name" text NOT NULL,
	"demand_mode" text DEFAULT 'estimated_precise' NOT NULL,
	"default_forecast_method" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_customer_code_unique" UNIQUE("customer_code")
);
--> statement-breakpoint
CREATE TABLE "demand_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"dc_id" text NOT NULL,
	"product_id" text NOT NULL,
	"demand_type" text NOT NULL,
	"demand_date" date NOT NULL,
	"demand_period" text DEFAULT 'day' NOT NULL,
	"quantity_ton" numeric(12, 3) NOT NULL,
	"confidence_level" numeric(5, 2),
	"source" text DEFAULT 'manual' NOT NULL,
	"version" text DEFAULT 'v1' NOT NULL,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "historical_sales" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"dc_id" text NOT NULL,
	"product_id" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"quantity_ton" numeric(12, 3) NOT NULL,
	"source_year" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventories" (
	"id" text PRIMARY KEY NOT NULL,
	"warehouse_id" text NOT NULL,
	"product_id" text NOT NULL,
	"batch_no" text,
	"on_hand_qty_ton" numeric(12, 3) DEFAULT '0' NOT NULL,
	"available_qty_ton" numeric(12, 3) DEFAULT '0' NOT NULL,
	"allocated_qty_ton" numeric(12, 3) DEFAULT '0' NOT NULL,
	"frozen_qty_ton" numeric(12, 3) DEFAULT '0' NOT NULL,
	"safety_stock_qty_ton" numeric(12, 3) DEFAULT '0' NOT NULL,
	"expiry_date" date,
	"update_source" text DEFAULT 'manual' NOT NULL,
	"update_time" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'normal' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operation_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"action_type" text NOT NULL,
	"object_type" text NOT NULL,
	"object_id" text NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "parameters" (
	"key" text PRIMARY KEY NOT NULL,
	"value_json" jsonb NOT NULL,
	"label" text NOT NULL,
	"category" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_customer_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"product_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_customer_bindings_product_id_customer_id_unique" UNIQUE("product_id","customer_id"),
	CONSTRAINT "product_customer_bindings_customer_id_product_id_unique" UNIQUE("customer_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" text PRIMARY KEY NOT NULL,
	"product_code" text NOT NULL,
	"product_name" text NOT NULL,
	"product_family" text NOT NULL,
	"base_unit" text DEFAULT 'ton' NOT NULL,
	"box_conversion_rate" numeric(12, 3) NOT NULL,
	"is_substitutable" boolean DEFAULT false NOT NULL,
	"shelf_life_days" integer,
	"min_production_qty" numeric(12, 3),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_product_code_unique" UNIQUE("product_code")
);
--> statement-breakpoint
CREATE TABLE "restore_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"backup_file_id" text NOT NULL,
	"status" text NOT NULL,
	"requested_by" text,
	"pre_restore_backup_file_id" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shipments" (
	"id" text PRIMARY KEY NOT NULL,
	"shipment_code" text NOT NULL,
	"product_id" text NOT NULL,
	"quantity_ton" numeric(12, 3) NOT NULL,
	"origin" text,
	"destination_port" text NOT NULL,
	"target_warehouse_id" text NOT NULL,
	"planned_production_date" date,
	"production_finish_date" date,
	"etd" date,
	"atd" date,
	"eta" date,
	"ata" date,
	"customs_days" integer DEFAULT 7 NOT NULL,
	"inspection_delay_days" integer DEFAULT 0 NOT NULL,
	"port_to_warehouse_days" integer DEFAULT 3 NOT NULL,
	"expected_available_date" date NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"remark" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipments_shipment_code_unique" UNIQUE("shipment_code")
);
--> statement-breakpoint
CREATE TABLE "shortages" (
	"id" text PRIMARY KEY NOT NULL,
	"calculation_run_id" text NOT NULL,
	"demand_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"dc_id" text NOT NULL,
	"product_id" text NOT NULL,
	"demand_date" date NOT NULL,
	"required_qty_ton" numeric(12, 3) NOT NULL,
	"allocated_qty_ton" numeric(12, 3) NOT NULL,
	"shortage_qty_ton" numeric(12, 3) NOT NULL,
	"affected_warehouse_id" text,
	"reason" text NOT NULL,
	"risk_level" text NOT NULL,
	"suggested_action" text NOT NULL,
	"owner" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text NOT NULL,
	"password_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE "warehouses" (
	"id" text PRIMARY KEY NOT NULL,
	"warehouse_code" text NOT NULL,
	"warehouse_name" text NOT NULL,
	"port_name" text NOT NULL,
	"region" text NOT NULL,
	"warehouse_type" text DEFAULT 'port' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warehouses_warehouse_code_unique" UNIQUE("warehouse_code")
);
--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_calculation_run_id_calculation_runs_id_fk" FOREIGN KEY ("calculation_run_id") REFERENCES "public"."calculation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_dc_id_customer_dcs_id_fk" FOREIGN KEY ("dc_id") REFERENCES "public"."customer_dcs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_calculation_run_id_calculation_runs_id_fk" FOREIGN KEY ("calculation_run_id") REFERENCES "public"."calculation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_demand_id_demand_plans_id_fk" FOREIGN KEY ("demand_id") REFERENCES "public"."demand_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_dc_id_customer_dcs_id_fk" FOREIGN KEY ("dc_id") REFERENCES "public"."customer_dcs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_source_warehouse_id_warehouses_id_fk" FOREIGN KEY ("source_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_target_dc_id_customer_dcs_id_fk" FOREIGN KEY ("target_dc_id") REFERENCES "public"."customer_dcs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_adjusted_by_users_id_fk" FOREIGN KEY ("adjusted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_files" ADD CONSTRAINT "backup_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_runs" ADD CONSTRAINT "calculation_runs_triggered_by_users_id_fk" FOREIGN KEY ("triggered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_dc_warehouse_routes" ADD CONSTRAINT "customer_dc_warehouse_routes_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_dc_warehouse_routes" ADD CONSTRAINT "customer_dc_warehouse_routes_dc_id_customer_dcs_id_fk" FOREIGN KEY ("dc_id") REFERENCES "public"."customer_dcs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_dc_warehouse_routes" ADD CONSTRAINT "customer_dc_warehouse_routes_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_dc_warehouse_routes" ADD CONSTRAINT "customer_dc_warehouse_routes_customer_id_dc_id_customer_dcs_customer_id_id_fk" FOREIGN KEY ("customer_id","dc_id") REFERENCES "public"."customer_dcs"("customer_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_dcs" ADD CONSTRAINT "customer_dcs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD CONSTRAINT "demand_plans_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD CONSTRAINT "demand_plans_dc_id_customer_dcs_id_fk" FOREIGN KEY ("dc_id") REFERENCES "public"."customer_dcs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD CONSTRAINT "demand_plans_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD CONSTRAINT "demand_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD CONSTRAINT "demand_plans_customer_id_dc_id_customer_dcs_customer_id_id_fk" FOREIGN KEY ("customer_id","dc_id") REFERENCES "public"."customer_dcs"("customer_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_plans" ADD CONSTRAINT "demand_plans_customer_id_product_id_product_customer_bindings_customer_id_product_id_fk" FOREIGN KEY ("customer_id","product_id") REFERENCES "public"."product_customer_bindings"("customer_id","product_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_sales" ADD CONSTRAINT "historical_sales_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_sales" ADD CONSTRAINT "historical_sales_dc_id_customer_dcs_id_fk" FOREIGN KEY ("dc_id") REFERENCES "public"."customer_dcs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_sales" ADD CONSTRAINT "historical_sales_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_logs" ADD CONSTRAINT "operation_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_customer_bindings" ADD CONSTRAINT "product_customer_bindings_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_customer_bindings" ADD CONSTRAINT "product_customer_bindings_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restore_jobs" ADD CONSTRAINT "restore_jobs_backup_file_id_backup_files_id_fk" FOREIGN KEY ("backup_file_id") REFERENCES "public"."backup_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restore_jobs" ADD CONSTRAINT "restore_jobs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restore_jobs" ADD CONSTRAINT "restore_jobs_pre_restore_backup_file_id_backup_files_id_fk" FOREIGN KEY ("pre_restore_backup_file_id") REFERENCES "public"."backup_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_target_warehouse_id_warehouses_id_fk" FOREIGN KEY ("target_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortages" ADD CONSTRAINT "shortages_calculation_run_id_calculation_runs_id_fk" FOREIGN KEY ("calculation_run_id") REFERENCES "public"."calculation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortages" ADD CONSTRAINT "shortages_demand_id_demand_plans_id_fk" FOREIGN KEY ("demand_id") REFERENCES "public"."demand_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortages" ADD CONSTRAINT "shortages_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortages" ADD CONSTRAINT "shortages_dc_id_customer_dcs_id_fk" FOREIGN KEY ("dc_id") REFERENCES "public"."customer_dcs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortages" ADD CONSTRAINT "shortages_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shortages" ADD CONSTRAINT "shortages_affected_warehouse_id_warehouses_id_fk" FOREIGN KEY ("affected_warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE no action ON UPDATE no action;