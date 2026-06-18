# Stoka Test Hang Investigation

## Summary

`npm run test` was attempted as part of A9.3. FormDesk tests completed, then the command entered Stoka tests. Stoka produced no output for long intervals under the default reporter, eventually showed one failing `tests/integration/planPickupFlow.test.ts` test, and then did not reach a final summary before it was manually stopped with exit code 130.

The visible failing test did not reproduce when run directly. The full Stoka suite passed when run with verbose output and explicit Vitest test/hook timeouts. Current evidence points to a test-signal issue: the Stoka suite is slow under the default reporter and can look hung because many integration tests take 2-3 seconds each and the default reporter emits little progress until file summaries.

## Commands Run

| Command | Result | Last Visible Output | Notes |
|---|---|---|---|
| `npm run test` | stopped, exit 130 | `tests/integration/planPickupFlow.test.ts (12 tests \| 1 failed)`, failing case `returns SKU trend points for plan, buffered plan, customer orders and forecast inventory balance` | FormDesk completed first. Stoka then emitted one file-level failure and did not finish before manual stop. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/planPickupFlow.test.ts --testTimeout=10000 --hookTimeout=10000` | passed, exit 0 | 12 tests passed | The visible failing file passed in isolation. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose --testTimeout=10000 --hookTimeout=10000` | passed, exit 0 | 69 files, 418 tests passed, duration about 426.73s | Full Stoka suite passed with verbose progress and explicit test/hook timeouts. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose server/modules/shipment` | passed, exit 0 | 1 shipment repository test passed | Focused shipment validation can run. |

## Suspected Cause

The primary cause appears to be weak default test progress output combined with a slow Stoka integration suite. The transient `planPickupFlow` failure shown during the stopped root run did not reproduce in direct file execution or in the full verbose Stoka run.

## Evidence

- Full Stoka verbose run passed: 69 files and 418 tests.
- The `planPickupFlow` file passed in isolation with all 12 tests.
- Focused shipment backend test passed.
- Stoka server build passed.
- No production code was changed during diagnosis.

## Immediate Recommendation

For reliable local and CI signal, run Stoka tests with verbose output or add a dedicated non-watch test script that includes:

```bash
vitest run --fileParallelism=false --reporter=verbose --testTimeout=10000 --hookTimeout=10000
```

Do not treat default-reporter silence as a product failure without a final test summary.

## Does this block A10?

Answer: no.

## Reason

A10 is a narrow shipment backend refactor. The hard gates passed, focused shipment validation can run, the Stoka server build passes, and the full Stoka suite passed under the more diagnostic command.

## Follow-up Fix

Add a stable Stoka validation script, for example `test:run:verbose`, or adjust the existing script if the team accepts the more verbose output and explicit timeouts. Consider investigating the transient `planPickupFlow` file-level failure if it reappears in a completed run.
