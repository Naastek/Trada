ALTER TABLE "shipment_schedule_lines" ADD COLUMN "delay_days" integer DEFAULT 0 NOT NULL CONSTRAINT "chk_shipment_schedule_line_delay" CHECK ("shipment_schedule_lines"."delay_days" >= 0);
