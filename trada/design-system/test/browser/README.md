# SearchField scroll regression

Run from the repository root, with dependencies installed:

```sh
npm exec vite -- trada/design-system/test/browser --host 127.0.0.1 --port 5199 --strictPort
```

Open `http://127.0.0.1:5199/search-field-scroll.html` in a real browser. At a desktop
viewport of at least 1024 CSS pixels, the page asserts that below-fold search
labels do not enlarge the document, jumping to the orders section scrolls only
the main region, the sidebar stays at the top, and focusing the search input
preserves visibility. At mobile widths it checks document scrolling and input
visibility instead. Both paths check horizontal overflow. The result is shown
on the page and in `document.documentElement.dataset.result` (`pass` or `fail`).

Append `?baseline=1` to remove SearchField's positioning boundary **in this test
only**. At desktop widths this must fail with document overflow and shell
displacement, reproducing the original bug. Reload without the parameter to
verify the current implementation. The fixture renders the real shared
`SearchField` and `Page`, and loads the full shared stylesheet. It uses no API,
account, database or persisted data. Stop the Vite process with Ctrl-C to clean
up; there is no data to remove.

## Sidebar bottom regression

Using the same Vite command, open `http://127.0.0.1:5199/sidebar-bottom.html`.
This renders the real AppShell with synthetic navigation and the selected app's
stylesheet; it does not exercise authentication or business APIs.
Use `?app=folio`, `formdesk`, `stoka`, `seal`, `expenses`, `richer`, `calculator`,
or `scaffold`. FormDesk includes multiple navigation roots. Append `&long=1`
for overflow and `&collapsed=1` for collapsed navigation. Check desktop and
mobile viewports. The visible result and `data-result` must report `pass`.
The checks measure footer bottom alignment, version clearance, scrollability,
last-item reachability, and footer stability while scrolling.
`?app=folio&baseline=1` removes the new navigation container in the fixture only;
it must fail desktop bottom alignment, proving the original regression is caught.
The data is synthetic and in memory; no account or cleanup script is needed.

## Dynamic summary regression

Using the same Vite command, open `http://127.0.0.1:5199/dynamic-summary.html?app=expenses&container=540&count=5`.
The `app` parameter accepts every runtime App key and loads its real stylesheet.
Check desktop and 390px viewports, including a 540px container inside the desktop:
metrics must wrap within their container without horizontal page overflow; five
items have no expand action, while `count=6` expands from five to six and collapses
back. In summary settings, both switch tracks must align on the right and remain
stationary when toggled. A details-only item must still be accessible by expanding.
The fixture uses synthetic metrics and session-only preferences, without API or
business writes. Stop only the Vite process started for this check.

## HelpTip compatibility

Using the same Vite command, open `http://127.0.0.1:5199/help-tip.html?app=stoka`.
The `app` parameter accepts every runtime frontend key from the app manifest,
including `passauth`. Each page loads that app's real stylesheet and renders the
shared icon and text help triggers with synthetic explanations. Check hover,
keyboard focus, click/touch, Escape, pointer movement into the bubble, and narrow
viewport containment. The text button must have a dotted underline and no icon;
the existing icon button must remain 24 by 24 CSS pixels. This fixture checks
shared control compatibility, not app authentication or business flows. It uses
no API, account, database or persisted data; stop Vite to clean up.

## Full App stylesheet compatibility catalog

Using the same Vite command, open `http://127.0.0.1:5199/design-system.html?app=folio`.
The manifest supplies all ten valid runtime App keys. This independent fixture
loads each App's real stylesheet and renders shared fields, choices, buttons,
HelpTip, states and a Modal. Check default/disabled/invalid controls, keyboard
selection, Escape and focus return, and the explicit error/retry transition at
desktop and narrow widths. Append `&clearable=1` to exercise the opt-in search
clear action and verify focus returns to the input. Use both normal and reduced motion. The fixture has
no API, business account or persisted data; it proves shared control compatibility,
not authentication or complete App workflows. Results and remaining task checks
are recorded in the implementation ledger. Stop only the Vite process you started.


## Reproduce the first implementation batch

From the repository root with the existing Node 22 dependencies and an already
installed Playwright browser, use the portable runner. Set `PLAYWRIGHT_MODULE`
to the installed Playwright module's path or resolvable package specifier.
No package or browser download is performed by the runner.

```sh
node --import tsx trada/design-system/test/browser/acceptance/run.mjs --verify-evidence
node --import tsx trada/design-system/test/browser/acceptance/run.mjs --suite all --output "$PWD/output/design-system-replay-$(date +%Y%m%d-%H%M%S)" --playwright-module "$PLAYWRIGHT_MODULE"
```

The output directory must be new. `--suite compatibility`, `pilots`, or `identity`
runs one suite; `--apps` is supported only with `compatibility` or `identity`.
The `pilots` and `all` suites reject `--apps` so a partial selection cannot be
reported as full acceptance. The compatibility suite
compares current measurements with the checked-in historical before JSON, or
an explicit `--baseline` file. A subset is not full-batch acceptance. Results
record their actual environment and source provenance. Screenshots are opt-in
with `--screenshots`; videos, databases, logs and browser output are never
committed. The runner uses synthetic data, new loopback ports and empty env
files; it closes owned browsers/services and retains its synthetic SQLite.

The controlled historical JSON and source hashes live in
[`docs/ui/design-system-evidence`](../../../../docs/ui/design-system-evidence/evidence-manifest.json).
These imports lack original commit/runner/lock provenance and are not current
replay claims. See the [implementation ledger](../../../../docs/ui/DESIGN_SYSTEM_IMPLEMENTATION_LEDGER.md)
for viewports, fixture limitations, historical Seal blocked cases, actual
commands and results. A successful replay proves the specified frontend tasks,
not real OAuth, backend RBAC, production behavior or every App workflow.
