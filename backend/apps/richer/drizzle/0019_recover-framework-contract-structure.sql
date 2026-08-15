UPDATE "legal_contracts" AS "contract"
SET "contract_structure" = 'framework'
WHERE "contract"."contract_structure" <> 'framework'
  AND EXISTS (
    SELECT 1
    FROM "legal_contract_revisions" AS "initial_revision"
    WHERE "initial_revision"."contract_id" = "contract"."id"
      AND "initial_revision"."revision_number" = 1
      AND "initial_revision"."change_reason" <> '历史合同迁移'
      AND (
        "initial_revision"."currency" IS NULL
        OR "initial_revision"."quantity" IS NULL
        OR "initial_revision"."unit_price" IS NULL
        OR "initial_revision"."tax_basis" IS NULL
        OR "initial_revision"."tax_rate" IS NULL
        OR "initial_revision"."price_basis" IS NULL
        OR "initial_revision"."payment_days" IS NULL
        OR "initial_revision"."execution_start_date" IS NULL
        OR "initial_revision"."execution_end_date" IS NULL
      )
  );
