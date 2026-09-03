ALTER TABLE "shipment_schedule_snapshots" DROP CONSTRAINT "shipment_schedule_snapshots_template_id_inventory_import_templates_id_fk";
--> statement-breakpoint
ALTER TABLE "shipment_schedule_lines" ADD CONSTRAINT "chk_shipment_schedule_line_quantity" CHECK ("shipment_schedule_lines"."quantity_ton" > 0);--> statement-breakpoint
ALTER TABLE "shipment_schedule_lines" ADD CONSTRAINT "chk_shipment_schedule_line_week" CHECK ("shipment_schedule_lines"."schedule_week" between 1 and 53);--> statement-breakpoint
ALTER TABLE "shipment_schedule_lines" ADD CONSTRAINT "chk_shipment_schedule_line_year" CHECK ("shipment_schedule_lines"."schedule_year" between 2000 and 2100);--> statement-breakpoint
ALTER TABLE "shipment_schedule_lines" ADD CONSTRAINT "chk_shipment_schedule_line_sunday" CHECK (extract(isodow from "shipment_schedule_lines"."available_date") = 7);--> statement-breakpoint
ALTER TABLE "shipment_schedule_snapshots" ADD CONSTRAINT "chk_shipment_schedule_snapshot_year" CHECK ("shipment_schedule_snapshots"."schedule_year" between 2000 and 2100);