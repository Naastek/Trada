-- Read-only preflight check before Step-1 migration:
-- Lists every folio.contracts row, its classification (A/B/C/D), and the previewed title.
-- Matches the TypeScript migration rules in `packages/trada-core-db/src/contractRef.ts`:
-- 1. Normalizes full-width ASCII digits/letters/separators to half-width before comparison.
-- 2. Detects conflicting contract numbers including hyphen/slash/underscore tokens (e.g. XS-2026-01),
--    while ignoring calendar dates (YYYY-MM-DD / YYYY-MM) and unit specs (10kg).
-- 3. Category C rows keep `title_before` by default instead of concatenating a conflicting number.
-- Safe to run on local or production Core PostgreSQL (strictly SELECT, zero side effects).

WITH normalized AS (
  SELECT
    code,
    status,
    title AS title_before,
    original_contract_number AS orig_before,
    translate(
      coalesce(title, ''),
      '０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ－＿／．',
      '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_/.'
    ) AS title_hw,
    translate(
      coalesce(btrim(original_contract_number), ''),
      '０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ－＿／．',
      '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_/.'
    ) AS orig_hw
  FROM folio.contracts
),
classified AS (
  SELECT
    code,
    status,
    title_before,
    orig_before,
    regexp_replace(lower(title_hw), '[\s()（）]+', '', 'g') AS norm_title,
    regexp_replace(lower(orig_hw), '[\s()（）]+', '', 'g') AS norm_orig,
    regexp_replace(
      regexp_replace(
        title_hw,
        '(^|[^A-Za-z0-9_/.-])(19|20)[0-9]{2}[-/.](0?[1-9]|1[0-2])([-/.](0?[1-9]|[12][0-9]|3[01]))?($|[^A-Za-z0-9_/.-])',
        '\1 \5',
        'g'
      ),
      '(^|[^A-Za-z0-9_/.-])[0-9]+(\.[0-9]+)?(kg|g|mg|ml|l|t|mt|mm|cm|m|pcs)($|[^A-Za-z0-9_/.-])',
      '\1 \4',
      'gi'
    ) AS title_for_conflict_check
  FROM normalized
),
evaluated AS (
  SELECT
    code,
    status,
    title_before,
    orig_before,
    norm_title,
    norm_orig,
    (
      title_for_conflict_check ~ '[A-Za-z0-9]{6,}'
      OR title_for_conflict_check ~ '(^|[^A-Za-z0-9_/.-])[A-Za-z0-9]+[-_/][A-Za-z0-9]+([-_/][A-Za-z0-9]+)*($|[^A-Za-z0-9_/.-])'
    ) AS has_existing_contract_token
  FROM classified
)
SELECT
  code,
  status,
  CASE
    WHEN norm_orig = '' THEN 'A_无原编号_保持不变'
    WHEN norm_title = '' THEN 'D_名称为空_直接取原编号'
    WHEN position(norm_orig IN norm_title) > 0 THEN 'A_名称已含原编号_保持不变'
    WHEN has_existing_contract_token THEN 'C_疑似编号不一致_保留原名称并人工核对'
    ELSE 'B_名称未含原编号_空格拼接'
  END AS merge_category,
  title_before,
  orig_before,
  CASE
    WHEN norm_orig = '' THEN btrim(title_before)
    WHEN norm_title = '' THEN btrim(orig_before)
    WHEN position(norm_orig IN norm_title) > 0 THEN btrim(title_before)
    WHEN has_existing_contract_token THEN btrim(title_before)
    ELSE btrim(title_before) || ' ' || btrim(orig_before)
  END AS title_after_preview
FROM evaluated
ORDER BY
  CASE
    WHEN norm_orig <> '' AND norm_title <> '' AND position(norm_orig IN norm_title) = 0 AND has_existing_contract_token THEN 0
    WHEN norm_orig <> '' AND norm_title <> '' AND position(norm_orig IN norm_title) = 0 THEN 1
    WHEN norm_orig <> '' AND norm_title = '' THEN 2
    ELSE 3
  END,
  code ASC;
