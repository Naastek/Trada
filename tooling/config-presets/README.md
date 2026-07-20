# Trada configuration presets

These presets encode only cross-app tooling invariants. They deliberately do
not accept generic `rules`, `proxy`, `compilerOptions`, or `override` objects:
such options would recreate the duplicated configurations under a new name.

| Area | Active long-lived adapters | Stable invariant | Explicit local variant | Deletion test | Lifecycle |
| --- | --- | --- | --- | --- | --- |
| Vite proxy | Platform, FormDesk, Stoka, Seal, Expenses | Canonical `/trada/{app}/api`, PassAuth bridge, and app API target selection | Platform's legacy PassAuth route; FormDesk/Stoka/Seal legacy routes; Stoka's `/api` proxy form; build/test/alias settings | Remove the helper and every active app must duplicate canonical route/rewrite behaviour | Fapiao is frozen and intentionally does not adopt the helper |
| ESLint | Platform, FormDesk, Seal, Expenses frontends and backends | TypeScript recommended policy, browser/node globals, React hooks/refresh where applicable, generated-output ignores | Stoka keeps its namespace and browser-only policy locally | Remove a baseline and eight active configs duplicate it byte-for-byte | Fapiao is frozen; Stoka remains a supported, explicit variant |
| TypeScript | Platform, FormDesk, Stoka, Seal, Expenses frontends and backends | ECMAScript target, module resolution, strictness, standard runtime libraries, no-emit mode by runtime | Include roots, build-info path, aliases, `resolveJsonModule`, unused checks, and Stoka compiler behaviour remain local | Remove a base and every active app must repeat the language/runtime invariants | Fapiao is frozen and intentionally not migrated |

When a new application needs a difference not represented above, keep that
difference in its own config. Do not add an options bag to a preset. Promote a
new invariant only after it has at least two active, long-lived consumers and
the business/lifecycle boundaries are demonstrably identical.
