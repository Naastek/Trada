-- Recalculate derived shipment milestones after changing the business sequence to
-- arrival delay -> customs inspection -> customs clearance -> CIQ -> warehouse.
-- Original ETA and configured duration fields are preserved.
-- @pg-mem-skip: pg-mem test setup does not need this production data backfill.
CREATE OR REPLACE FUNCTION stoka_add_business_days_for_shipment_flow(start_date date, day_count integer)
RETURNS date
LANGUAGE sql
STABLE
AS $$
  WITH RECURSIVE walk(day, remaining) AS (
    SELECT start_date, GREATEST(COALESCE(day_count, 0), 0)
    UNION ALL
    SELECT
      next_day,
      remaining - CASE
        WHEN COALESCE(
          (
            SELECT CASE business_calendar_days.kind
              WHEN 'holiday' THEN false
              WHEN 'makeup_workday' THEN true
              ELSE NULL
            END
            FROM business_calendar_days
            WHERE business_calendar_days.date = next_day
            LIMIT 1
          ),
          EXTRACT(ISODOW FROM next_day) NOT IN (6, 7)
        )
        THEN 1
        ELSE 0
      END
    FROM (
      SELECT day + 1 AS next_day, remaining
      FROM walk
      WHERE remaining > 0
    ) step
  )
  SELECT day
  FROM walk
  WHERE remaining = 0
  ORDER BY day
  LIMIT 1
$$;

WITH base AS (
  SELECT
    id,
    eta + COALESCE(arrival_delay_days, 0) AS expected_arrival_date,
    COALESCE(customs_inspection_days, 0) AS customs_inspection_days,
    COALESCE(customs_days, 0) AS customs_days,
    COALESCE(ciq_days, 0) AS ciq_days,
    COALESCE(port_to_warehouse_days, 0) AS port_to_warehouse_days
  FROM shipments
  WHERE eta IS NOT NULL
),
inspection AS (
  SELECT
    id,
    expected_arrival_date,
    customs_days,
    ciq_days,
    port_to_warehouse_days,
    stoka_add_business_days_for_shipment_flow(expected_arrival_date, customs_inspection_days) AS expected_customs_inspection_complete_date
  FROM base
),
customs AS (
  SELECT
    id,
    expected_arrival_date,
    expected_customs_inspection_complete_date,
    ciq_days,
    port_to_warehouse_days,
    stoka_add_business_days_for_shipment_flow(expected_customs_inspection_complete_date, customs_days) AS expected_customs_complete_date
  FROM inspection
),
ciq AS (
  SELECT
    id,
    expected_arrival_date,
    expected_customs_inspection_complete_date,
    expected_customs_complete_date,
    port_to_warehouse_days,
    stoka_add_business_days_for_shipment_flow(expected_customs_complete_date, ciq_days) AS expected_ciq_certification_date
  FROM customs
),
warehouse AS (
  SELECT
    id,
    expected_arrival_date,
    expected_customs_inspection_complete_date,
    expected_customs_complete_date,
    expected_ciq_certification_date,
    expected_ciq_certification_date + port_to_warehouse_days AS expected_warehouse_date
  FROM ciq
)
UPDATE shipments
SET expected_arrival_date = warehouse.expected_arrival_date,
    expected_customs_inspection_complete_date = warehouse.expected_customs_inspection_complete_date,
    expected_customs_complete_date = warehouse.expected_customs_complete_date,
    expected_ciq_certification_date = warehouse.expected_ciq_certification_date,
    expected_warehouse_date = warehouse.expected_warehouse_date,
    expected_available_date = warehouse.expected_warehouse_date
FROM warehouse
WHERE shipments.id = warehouse.id;

DROP FUNCTION stoka_add_business_days_for_shipment_flow(date, integer);
