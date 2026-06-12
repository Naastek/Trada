# @trada/ui

Shared UI conventions that are safe to use across Trada apps:

- `appSwitch`: the app switcher entries (FormDesk / Stoka / PassAuth keys, hrefs, labels).
- `theme`: the shared theme modes (`sage` / `blue` / `clay`) and helpers.
- `choiceSelect`: the compact single/multi-select control shared from Stoka-style table filters.

Do not put app-specific business data, permissions, or production configuration in this package. App-specific pages, components, and styles stay inside each app.
