# FB12 Blocker

## Phase

FB12 - Final Documentation, Handoff, and Completion Gate

## What failed

The physical frontend/backend split and supporting docs/scripts/build/lint/boundary checks were completed, but the required final root test gate did not pass in FB12.

Repeated full-suite reruns failed in the Stoka API suite with different symptoms:

- `parameters.test.ts`: expected invalid parameter updates to return 400, but a full root rerun returned 404.
- `users.test.ts`: expected retired local account lifecycle APIs to return `404 { message: '接口不存在' }`, but a full root rerun returned an empty 404 body.
- `fullMatrix.test.ts`: expected customer-plan creation to return 201, but a full Stoka API rerun returned 400.
- `operationsApi.test.ts`: final root `npm run test` rerun failed with `socket hang up`.

Focused reruns for the affected files and ordered prefixes passed, so the current evidence points to Stoka API full-suite instability rather than a deterministic source-path migration defect.

## Command / Evidence

```bash
npm run test
```

Output summary:

```txt
FAIL tests/integration/operationsApi.test.ts > operations api > uses parameter defaults for omitted ship schedule lead times
Error: socket hang up

Test Files  1 failed | 36 passed (37)
Tests       1 failed | 221 passed (222)
```

Earlier FB12 final-gate rerun:

```txt
FAIL tests/integration/parameters.test.ts > parameters api > rejects invalid day defaults while allowing safety stock ratios
expected 400, got 404

FAIL tests/integration/users.test.ts > users > retires local account lifecycle APIs in required PassAuth mode
expected 404 body { message: '接口不存在' }, got 404 with empty body
```

Full Stoka API verbose rerun:

```bash
npm --workspace ./backend/apps/stoka run test:run:verbose
```

Output summary:

```txt
FAIL tests/integration/fullMatrix.test.ts > full matrix inspection > returns source details for a full matrix period cell
expected 201 "Created", got 400 "Bad Request"
```

Focused reruns that passed:

```bash
npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/parameters.test.ts tests/integration/users.test.ts --testTimeout=10000 --hookTimeout=10000
npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/env.test.ts tests/integration/users.test.ts tests/integration/parameters.test.ts --testTimeout=10000 --hookTimeout=10000
npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/fullMatrix.test.ts --testTimeout=10000 --hookTimeout=10000
npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/inventoryXlsxImport.test.ts tests/integration/fullMatrix.test.ts --testTimeout=10000 --hookTimeout=10000
```

Ordered prefix through the previously failing `fullMatrix` file also passed:

```bash
npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/auth.test.ts tests/integration/masterData.test.ts tests/integration/planPickupFlow.test.ts tests/integration/calculationFlow.test.ts tests/integration/operationsApi.test.ts tests/integration/backup.test.ts tests/integration/shipmentXlsxImport.test.ts tests/integration/actualPickupXlsxImport.test.ts tests/integration/inventoryXlsxImport.test.ts tests/integration/fullMatrix.test.ts --testTimeout=10000 --hookTimeout=10000
```

## Suspected Cause

- Unknown.
- Current evidence is consistent with Stoka API full-suite test harness or resource-lifetime instability.
- No deterministic frontend/backend split source-path error has been proven because the affected files pass in isolation and in narrower ordered subsets.

## Risk if Continuing

Marking the split complete would violate the FB12 verification gate because the root `npm run test` command currently fails. Continuing to deployment handoff without resolving or explicitly accepting this risk could hide a real Stoka API runtime or test harness issue.

## Recommended Fix

1. Investigate Stoka API full-suite resource lifetime and process state:
   - in-memory `pg-mem` pool cleanup in `backend/apps/stoka/tests/fixtures/testDb.ts`
   - long-suite Supertest request lifecycle
   - automatic calculation side effects during write requests
   - module/env reset behavior
2. Add a deterministic reproduction or targeted harness fix.
3. Rerun:
   - `npm --workspace ./backend/apps/stoka run test:run`
   - `npm run test`
   - `npm run check:boundaries`
   - `npm run lint`
   - `npm run build`
   - `git diff --check`
4. Only then update `final-report.md` to `COMPLETE`.

## Can User Decide?

Yes

## Exact Question for User

Should FB12 remain blocked until `npm run test` passes cleanly, or do you want to explicitly accept the current Stoka API full-suite instability as an external/pre-existing test risk and proceed with handoff?
