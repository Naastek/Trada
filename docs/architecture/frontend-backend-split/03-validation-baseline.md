# Validation Baseline

Generated during FB0 on 2026-06-17 before migration file moves.

## Environment

| Item | Value |
|---|---|
| Branch | `codex/trada-deep-optimization-deploy` |
| Node | `v25.2.1` |
| npm | `11.6.2` |
| Clean install performed | no |

## Commands

| Command | Result | Notes |
|---|---|---|
| `git status --short` | pass with dirty tree | Existing modifications/untracked files recorded in `00-current-state.md`. |
| `npm run check:boundaries` | pass | `Dependency boundary check: ok`; scanned 194 source files. |
| `git diff --check` | pass | No whitespace errors. |
| `npm run lint` | pass | All current workspaces passed. |
| `npm run test` | interrupted | FormDesk passed 13 test files / 200 tests. Stoka emitted no further output for more than 3 minutes after starting and was interrupted with Ctrl-C. |
| `npm run build` | pass | Current combined packages build successfully. |

## Baseline Interpretation

The repository can lint, build, and pass the existing dependency boundary check before migration.

The full root test command is not a reliable baseline because it hangs in the Stoka portion before any split moves. This is documented as a pre-existing validation risk. Later phases should still run required focused/package checks and should record whether failures are migration-caused or the same pre-existing hang behavior.
