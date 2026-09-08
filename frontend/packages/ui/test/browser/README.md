# SearchField scroll regression

Run from the repository root, with dependencies installed:

```sh
npm exec vite -- frontend/packages/ui/test/browser --host 127.0.0.1 --port 5199 --strictPort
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
