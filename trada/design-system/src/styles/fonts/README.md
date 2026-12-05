# Vendored browser fonts

These six upright variable families are distributed by Fontsource under the SIL Open Font License 1.1. Each family retains its original `LICENSE`; the binary files are unchanged. `sources.json` records the exact npm package version, tarball URL, SHA-512 package integrity and SHA-256 of each shipped WOFF2 file. No runtime package install or external font service is needed.

The source is `@fontsource-variable/<family>@5.3.0`: use `index.css`, except Newsreader uses `standard.css` to retain its optical-size axis. The vendored `face.css` removes ` Variable` from the CSS family alias and points `url(...)` at `/trada/fonts/<family>/<file>.woff2` so all runtime-enabled apps share one immutable browser font cache without duplicating `.woff2` binaries into each app's `dist/assets/`. All upstream Unicode slices from those stylesheets are retained, including less common Chinese characters; the browser downloads only slices needed by displayed text. Coverage is bounded by the upstream font, not by a build-time scan of current UI labels.

To update, download the selected exact npm tarballs, verify their published integrity, copy only the referenced upright WOFF2 files and original license, apply the same CSS path/alias changes, and refresh `sources.json`. Do not subset from current application copy or add `local()` sources. Run the typography and launcher regression tests plus all frontend checks. Typography and font updates require a full release because the shared font directory lives in `trada-selector/fonts/`.

The shared CSS defines visual invariants only. Every live App references `/trada/fonts/<family>/*.woff2` served from the shared immutable `/trada/fonts/` route in production and by `createTradaReleasePlugin` during local Vite dev/preview. No authentication, permissions, business text, documents or data are owned here.

Upstream: [Fontsource](https://fontsource.org/docs/getting-started/variable).
