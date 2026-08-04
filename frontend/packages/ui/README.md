# @trada/ui

Shared UI conventions that are safe to use across Trada apps:

- `appSwitch`: manifest-backed switch entries for all runtime-enabled apps, with explicit presentation metadata and ordering.
- `shell`, `layout`, and `surfaces`: shared AppShell, navigation, page, card, and modal primitives.
- `form`, `controls`, `choiceSelect`, and `table`: generic inputs, buttons, selectors, and data-table behavior.
- `states` and `toast`: shared loading, empty, error, success, permission, and transient feedback UI.
- `authScreens` and `sessionGuard`: shared authentication/session-expiry presentation and client behavior.
- `styles.css` and `styles/*`: shared design tokens, z-index ladder, shell styles, and component foundations.
- Project scrollbar chrome is owned globally by `styles/foundation.css`, covering root, horizontal, vertical, and nested scroll surfaces in every app; no other shared or app stylesheet may override or hide it.
- `motion` and `motion.css`: shared motion tokens, React helpers, and reduced-motion safeguards.

Do not put app-specific business data, permissions, or production configuration in this package. App-specific pages, components, and styles stay inside each app.

The public entry points are declared in `package.json`; consumers should import those entry points rather than reaching into `src/`. Changes to shared UI require checking all five active apps and running the root architecture gate in addition to UI tests.

Every app mounts one `ToastProvider` at its React entrypoint and creates one App-local dispatcher with `createToastDispatcher`. Callers use an explicit `info`, `loading`, `success`, or `error` tone. A `loading` toast stays visible until the caller updates the same id to a terminal result or dismisses it; page-level loading, field validation, retryable errors, and durable business status remain in `states` or the owning form instead of being moved into an expiring toast.
