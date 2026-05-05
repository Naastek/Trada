DELETE FROM "allocations"
WHERE "demand_id" IN (
  SELECT "id" FROM "demand_plans" WHERE "status" IN ('cancelled', 'deleted')
);
--> statement-breakpoint
DELETE FROM "shortages"
WHERE "demand_id" IN (
  SELECT "id" FROM "demand_plans" WHERE "status" IN ('cancelled', 'deleted')
);
--> statement-breakpoint
DELETE FROM "allocations"
WHERE "source_type" = 'shipment'
  AND "source_id" IN (
    SELECT "id" FROM "shipments" WHERE "status" IN ('cancelled', 'deleted')
  );
--> statement-breakpoint
DELETE FROM "demand_plans"
WHERE "status" IN ('cancelled', 'deleted');
--> statement-breakpoint
DELETE FROM "shipments"
WHERE "status" IN ('cancelled', 'deleted');
