# Vendored browser fonts

These six upright variable families are distributed by Fontsource under the SIL Open Font License 1.1. Each family retains its original `LICENSE`; the binary files are unchanged. `sources.json` records the exact npm package version, tarball URL, SHA-512 package integrity and SHA-256 of each shipped WOFF2 file. No runtime package install or external font service is needed.

The source is `@fontsource-variable/<family>@5.3.0`: use `index.css`, except Newsreader uses `standard.css` to retain its optical-size axis. The vendored `face.css` only removes ` Variable` from the CSS family alias and changes `./files/` URLs to sibling files. All upstream Unicode slices from those stylesheets are retained, including less common Chinese characters; the browser downloads only slices needed by displayed text. Coverage is bounded by the upstream font, not by a build-time scan of current UI labels.

To update, download the selected exact npm tarballs, verify their published integrity, copy only the referenced upright WOFF2 files and original license, apply the same CSS path/alias changes, and refresh `sources.json`. Do not subset from current application copy or add `local()` sources. Run the typography and launcher regression tests plus all frontend checks. Typography and font updates require a full release because the static launcher has its own output root.

The shared CSS defines visual invariants only. Every live App independently bundles these files; removing an App does not change the other consumers. The launcher copies the same source into its own output. No authentication, permissions, business text, documents or data are owned here.

Upstream: [Fontsource](https://fontsource.org/docs/getting-started/variable).
