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
