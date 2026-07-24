# @trada/ui

Shared UI conventions that are safe to use across Trada apps:

- `appSwitch`: the app switcher entries (FormDesk / Stoka / PassAuth keys, hrefs, labels).
- `styles.css`: the shared fixed turquoise-green design tokens and component styles.
- `choiceSelect`: the compact single/multi-select control shared from Stoka-style table filters.
- `motion`: shared motion tokens and React helpers for page refreshes, floating surfaces, lists, and reduced-motion handling.
- `motion.css`: shared motion durations, easing curves, keyframes, and reduced-motion safeguards used by all app shells.

Do not put app-specific business data, permissions, or production configuration in this package. App-specific pages, components, and styles stay inside each app.
