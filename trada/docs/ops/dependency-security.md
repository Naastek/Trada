# Dependency security status

Last verified: 2026-08-13.

## Production dependency gate

Run:

```bash
npm audit --omit=dev --workspaces
```

The production graph must report zero known vulnerabilities before deployment.
Vite and `@vitejs/plugin-react` are frontend build tools. Backend `tsx` remains a
development tool: production services and Seal's `assets:recompress` maintenance
command run compiled JavaScript. `trada/tooling/scripts/check-boundaries.test.mjs` guards both
the dependency classification and the compiled Seal command. After building the
Seal backend, run the production-layout gate as well:

```bash
npm run verify:seal-production-layout
```

The gate builds an isolated temporary workspace, performs a real
`npm ci --omit=dev --workspaces`, proves `tsx` is absent, imports the compiled
command, and executes it against an empty disposable Seal database in dry-run
mode. The temporary install never reuses or rewrites the main workspace's
`node_modules`.

## Compatible security updates

The 2026-08-13 review updated the lockfile within compatible ranges, including
`concurrently` 10.0.4, `shell-quote` 1.9.0, `brace-expansion` 1.1.18/2.1.4/5.0.9,
`js-yaml` 4.3.1, `nanoid` 3.3.18, `postcss` 8.5.26, and `undici` 7.29.0.
Seal and Expenses now require `pdfjs-dist` 6.2.108 or newer within major 6 so
user-supplied PDFs do not pass through the vulnerable 5.6.83-6.2.107 range.
Use normal compatible updates plus the full build/test gate; never use
`npm audit fix --force` on this workspace.

### ExcelJS / uuid mitigation

ExcelJS 4.4.0 declares `uuid ^8.3.0`, while the current uuid advisory is fixed in
11.1.1. npm's advertised ExcelJS fix is an unsafe downgrade to 3.4.0, and neither
ExcelJS 4.4.1-prerelease.0 nor upstream `master` has widened the uuid range. The
root therefore pins `exceljs` exactly at 4.4.0 as the resolution anchor and applies
a scoped `exceljs -> uuid@11.1.1` override. Stoka keeps its normal `exceljs
^4.4.0` declaration and resolves to that hoisted, overridden instance; uuid is not
a direct root dependency.

This layout is deliberately guarded because a workspace-only nested override can
leave the old lock entry in place, while a global uuid override produces an
`invalid` npm tree. A clean `npm ci` followed by
`npm ls uuid exceljs --all --workspaces --depth=3` must exit zero and identify
`uuid@11.1.1` as `overridden`. ExcelJS has one CommonJS uuid import, destructuring
`v4`, which uuid 11 still provides. Keep all Stoka XLSX import/export tests, the
Stoka build, and the production audit green whenever either package changes. Do
not remove the root ExcelJS anchor while leaving the scoped override behind.

## Remaining development-only advisory

The full development audit currently reports one dependency chain as four Moderate entries:

```text
drizzle-kit 0.31.10
  -> @esbuild-kit/esm-loader 2.6.5
  -> @esbuild-kit/core-utils 3.3.2
  -> esbuild 0.18.20
```

This chain is used only by the migration-generation CLI and is absent from the production graph. npm's advertised fix is a breaking downgrade to `drizzle-kit` 0.18.1; the deprecated loader has no compatible patched release. Do not force that downgrade or override esbuild across its declared major range. Recheck when Drizzle publishes a release that removes `@esbuild-kit/esm-loader`, then validate `db:generate`, migrations, build, and tests before updating this note.
