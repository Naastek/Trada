# @trada/ui

`@trada/ui` owns business-agnostic UI primitives and visual invariants shared by every runtime-enabled Trada frontend. The normative product rules and exception registry live in `docs/ui/trada-ui-design-system.md`; this file documents the package contract.

## Public entry points

- `dynamicSummary`: `DynamicSummary` is the permanent, compact page-summary surface; `SummaryPreferencesProvider` supplies the current authenticated actor and app identity. App adapters supply authorized items, evidence states, urgency, real deadlines and drill actions. The shared module owns deterministic presentation ordering, expand/collapse, count/order/pin/details-only settings, drag and keyboard reordering, and interaction-stable positions. It never fetches data, infers business risk or persists metric values. Preferences are schema-versioned and scoped to actor + app + page in local browser storage; only identifiers and display choices are stored. Anonymous scopes use temporary in-memory preferences. Long-lived adapters are registered in `catalog.json`; removing any one leaves the module and other adapters unchanged. No application source or domain rules enter the shared package.
- `format`: pure decimal, currency, quantity, percent and timezone-explicit date/datetime formatters (`formatDecimal`, `formatMoney`, `formatQuantity`, `formatPercent`, `isNegativeDecimal`, `toMinorUnits`, `formatDate`, `formatDateTime`, `MISSING_VALUE`). Apps pass precision, unit, ISO currency and `timeZone`; missing or invalid values return `—`.

- `displayRemark`: trims a display remark and suppresses exact duplicates of caller-supplied labels, ignoring case. FormDesk, Stoka, Seal and PassAuth are long-lived independent adapters. Apps own role resolution and aliases; this helper owns no permissions, persistence or business rules. Removing any adapter leaves the helper and other consumers unchanged.

- `appSwitch`: manifest-backed switch entries for all runtime-enabled apps, with explicit presentation metadata and ordering.
- `shell`, `layout`, and `surfaces`: shared AppShell, navigation, page, card, modal, and `HelpTip` primitives. `HelpTip` accepts a short, noninteractive `content` explanation plus a required accessible `label`; it opens on hover, focus, and tap, then body-portals above scroll surfaces and Modal content. `Panel` / `CollapsiblePanel` expose the same behavior through `titleHint`, whose trigger name is `${title}说明`. AppShell owns the app sub-version (`vX.Y.Z`) above the software-switch divider, with a 12px positioning offset and reserved space above the switch cluster so it does not overlap scrolling navigation. The subdued version button opens shared, app-filtered Git history and identifies development builds.
- `form`, `controls`, `checkbox`, and `choiceSelect`: generic inputs, buttons (`Button` with optional `progress`/`done` ring and checkmark feedback, `CopyButton` with vertical wheel label flip and dynamic `getValue`, `copyTextToClipboard`, and `HoldConfirmButton` press-and-hold destructive safeguard), shared checkbox/switch controls (`Switch` ink-spread transition), `NumericControl` accelerated hold-stepping, `Field type="password"` optional `revealable` / `showStrength` (`evaluatePasswordStrength`), derived-value display fields, and custom selectors.
- `workspaceTabs`: `WorkspaceTabsPage` and `DocumentTabsBar` compose sticky, horizontally scrollable tactile tabs (`default` subviews and `document` multi-record tabs) with an associated panel. Supply a nonempty permitted `options` list and a valid `value`; callers own URL validation, permissions and child lifetimes. `actions` holds secondary status/actions. Long-lived adapters are registered in `catalog.json`; removing any one leaves this module and other adapters independent. It contains no business imports or navigation persistence.
- `table`: unified operational data table (`DataTable`), two-dimensional business matrix (`MatrixTable`), Scheme 03 Bitable-style compact view engine (`viewMode="full" | "compact"`, `TableViewProvider`, `TableViewPersistenceAdapter`, `createLocalStorageTableViewAdapter`, `TableViewControls`, `TableViewBar`, `TableHeaderQuickMenu`, header drag-to-reorder, multi-condition filter, collapsible grouping, multi-column sort, real sticky column freeze, named personal views and `viewProtection` locks), column settings (`TableColumnSettings`), control summary (`TableControlSummary`), shared empty-body presentation (`TableEmptyState`), semantic operational-table column geometry (`DataTableColumnGroup`, `DATA_TABLE_COLUMN_WIDTHS_REM`, `computeDataTableMinWidth`) with automatic readable minimum width (`--trada-data-table-auto-min-width`) and opt-in sticky first-column scrolling (`stickyFirstColumn` / `.trada-data-table--sticky-first-col`), responsive `TableToolbar`, `TableSortHeader`, `TableColumnFilter` (bottom sheet on `<= 767px` via `mobileSheet`), and touch-accessible `TruncatedCell`. Callers retain business rows, URL synchronization, permissions, and data fetching.
- `scrollArea`: interactive shared scroll surface that also exposes horizontal scroll state (`data-can-scroll-x`, `data-scrolled-x`, `data-scrolled-x-end`) for sticky-column shadows and overflow hints; scrollbar visual tokens are owned by `styles/tokens.css`; the `foundation.css` compatibility entry loads the global fallback.
- `states` and `toast`: shared loading (`LoadingState` and `FullscreenState` supporting semantic CSS `motif?: 'ring' | 'document' | 'sync' | 'stack'` with reduced-motion static geometry), empty, error, success, permission, and transient feedback UI.
- `authScreens` and `sessionGuard`: shared authentication/session-expiry presentation and client behavior.
- `styles/tokens.css`: the side-effect-free variable entry, with reference palette → semantic roles → component geometry. It does not reset elements or download fonts. `styles/foundation.css` remains a compatible ordered composition of typography, tokens, base reset, authentication presentation and inputs.
- `styles.css` and `styles/*`: shared design tokens, z-index ladder, shell styles, and component foundations. `styles/typography.css` owns font roles and self-hosted variable fonts for every runtime-enabled App and the independent launcher; see [font provenance](src/styles/fonts/README.md).
- `motion` and `motion.css`: shared motion tokens, React helpers, and reduced-motion safeguards.
- `floating`: `FloatingToolbar` / `FloatingAction` group workspace actions in a stable compact location; `FloatingPopover` owns anchored or pointer placement, shared surfaces, nested portals, unified overlay Escape unwinding (`registerOverlayLayer` / `getTopOverlayLayerId`), structured close reasons with interception (`OverlayCloseEvent` / `onBeforeClose`), single-overlay multi-trigger controllers (`createOverlayHandle` / `useOverlayHandle`), stateless Chinese IME guards (`isComposingEvent`, including macOS Safari `keyCode === 229`), menu navigation, explicit keyboard entry, focus return, same-group exclusivity, interruptible enter/exit motion, and mobile bottom-sheet drag-to-dismiss (`useBottomSheetDrag`, also consumed by `Drawer` and `Modal` sheets). `HelpTip`, date/choice selectors and the software switch consume this layer. Keep a popover mounted and change `open`; closing immediately makes its retained exit frame inert and hidden from assistive technology. Business data, authorization and persistence remain in app adapters.
- `patternCheck`: `checkPattern` and `assertPattern` verify rendered DOM keyboard and WAI-ARIA contracts (`dialog`, `menu`, `combobox`, `listbox`, `tabs`, `radiogroup`, `tooltip`) in component tests. See [`llms.txt`](./llms.txt) for a compact component and interaction quick-reference index.
- `syncStatus`: `SyncStatusBar` and `SyncStatusReadout` provide the compact shared status surface, including the official colored `FeishuMark`; details appear on hover, focus or tap. Stoka data/Feishu reads and Folio source/projection status are independent long-lived adapters; timestamps, failure states, API reads and business wording remain in each App. Removing either adapter leaves the component and the other App unchanged.
  The Feishu mark's origin and attribution are recorded in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
- `deletionNotices`: `DeletionNoticeCenter` provides a non-blocking, user-scoped change feed with focus refresh and bounded polling. Folio and Stoka are long-lived adapters; each App owns endpoints, session handling, permission decisions, actor identity and restore callbacks. The shared layer only renders feed state, marks one user's notice as known through its callback, and clears state when that identity changes.

`theme` exports the four preset IDs, controlled `ThemeProvider`, `useTheme`, `ThemeSelector`, and status-bar color helpers (`THEME_STATUS_BAR_COLORS`, `getThemeStatusBarColor`).
It owns token application, live `<meta name="theme-color">` synchronization across the four brand presets and light/dark appearance, and accessible choices only. PassAuth and Folio are independent
adapters: removing either leaves the shared selector and the other adapter unchanged.
The product controller in `frontend/integrations/themePreference` owns self-account API,
scoped cache, request ordering and session invalidation. Preview never accesses preferences.
All runtime-enabled authenticated App roots use the controller; login and the static launcher use the default.

Consumers import declared package entry points; deep imports from `src/` are not part of the contract.

## Feedback and evidence additions (2026-10-26)

The [component usage guide](../../docs/ui/component-feedback-and-evidence.md) documents `Button loading/loadingLabel`, field error/description wiring, controlled `TableToolbar`, `EvidenceMarker` and `ThemeProvider scheme`.

`evidence` exports a named, keyboard-accessible source action (`EvidenceMarker`), field provenance (`FieldProvenance`), viewport toolbar (`DocumentViewportToolbar`), bidirectional focus sync (`useEvidenceSync`), and container-scoped touch pinch/pan/double-tap zoom (`useDocumentTouchZoom`). Expenses PDF review and Buttercheck evidence images are independent adapters. Apps retain coordinates, source identity, authority, selected field, focus callbacks and data writes; removing either adapter leaves the other unchanged. `table` additionally exports a presentation-only `TableToolbar`: Folio and Richer supply their own query, rows, URL and atomic reset semantics.

`ThemeProvider scheme` is a controlled appearance API, defaulting to light. It does not change the four account brand IDs or persist a new user preference. Dark semantic roles are available for component previews; the product has no new persisted dark-mode switch in this change.

## Architecture catalog and product actions

[`catalog.json`](catalog.json) indexes every public entry, exported member, internal module, owner and real App adapter. Its AST regression checks reject unregistered exports/modules, invented consumers, reverse layer dependencies and business/network code in shared UI. `existing-unverified` records source adoption; it does not mean a component or an App task has passed browser acceptance. New stable claims require versioned behavior and browser evidence.

`SidebarUserMenu.productActions` and `AppShell.mobile.productActions` are named product slots. The product composition root owns the Feishu settings provider/controller in `frontend/integrations/feishuIdentity`; the shared shell neither imports it nor calls business APIs. Existing account/logout actions remain caller-owned. Mobile product actions use `MobileMenuAction`, which closes the menu before opening the supplied action.

`SearchField` remains available from `@trada/ui/form`. Its opt-in `clearable` action emits exactly one empty query and returns focus to the input without submitting a surrounding form. The App owns the query, URL and filtering; disabled, empty and legacy fields do not expose an active clear action. Folio and Richer are independent adapters.

## Ownership boundary

Add a primitive here only when at least two long-lived consumers share the same business-agnostic invariant. Keep app pages, domain state, business permissions, workflow rules, API clients, business-specific tables/drawers, and production configuration in the owning app. Similar markup alone is not a shared contract.

Changes to an existing shared primitive require explicit scope confirmation, review of all manifest runtime-enabled frontends, and focused regression coverage. Prefer extending a narrow semantic prop or slot over exposing app CSS/class internals.

`HelpTip` supports independent long-lived app adapters through `Panel` / `CollapsiblePanel` `titleHint`; removing an adapter requires no change to the primitive or other adapters. It owns only progressive disclosure mechanics, never business data, workflow links, permissions, or help-page content.

`HelpTip` also accepts optional `triggerText` for a standalone short label that opens its own explanation. It renders one text button with a dotted underline; `label` must include the visible text. Omitting or passing blank `triggerText` retains the information icon. Both forms use the same hover, focus, click/touch, Escape and floating-layer behavior. Keep the icon beside labels that already select, sort, navigate or label a form input. Text triggers cannot contain interactive children. Existing icon consumers require no migration.

`floating` has independent long-lived adapters in FormDesk and Stoka action groups, and Expenses and Richer pointer menus. Their common invariant is presentation and interaction, not business actions. Deleting either adapter requires no change in another consumer; the shared module imports no app source. A supplied `returnFocusRef` may be cleared when a menu launches a subsequent dialog so exit cannot steal its focus. Same-level interactive panels opt into an `exclusiveGroup`; children retain their own lifecycle. Specialized PDF previews, transient Toasts and the session hard gate retain their dedicated shared contracts.

## Non-negotiable invariants

- `Page` is the only page-header implementation and always wraps its children in the shared `workspace-content` vertical rhythm. Apps do not recreate page-section spacing with sibling margins; visible-title exceptions are registered in the design-system document.
- Business choices use `SelectField` or `ChoiceSelectControl`, never a native `<select>` in app code. For a user-maintainable option source, pass `createAction` so the dropdown ends with a real `＋ 新增…` action; do not place a sibling plus button beside the field or encode creation as a fake option value. Fixed enums, filters, permissions, external synchronized directories, and historical references do not expose create actions.
- Use `DisplayField` for a value automatically derived from a choice or supplied by preselected context. Do not simulate it with `Field` plus an empty `onChange` and `disabled`; when the user can still choose the reference, use `SelectField` instead.
- Uploads use `FileInput`; app code does not render native file inputs.
- Checkbox-style selection uses `Checkbox` / `CheckboxField`, while binary on/off settings use `Switch` / `SwitchField`. These controls render shared button-based semantics and visuals; neither app code nor shared UI code renders a native `<input type="checkbox">`. Authorization, table selection, bulk selection, and compact option lists keep their business logic in the owning App but still consume the shared control. App CSS may position the control, but it must not redraw its indicator, checked state, focus ring, or disabled state.
- A table that keeps useful column headers renders `TableEmptyState` inside `tbody`; do not leave an empty `tbody`, hand-write a plain `colSpan` message, or append generic `EmptyState` after the table. If the entire table is intentionally omitted, use standalone `EmptyState` instead.
- Generic dialogs use `Modal`; durable states use `states`; transient feedback uses the single app-level `ToastProvider`.
- Every runtime App uses `useIdleSessionGuard` plus `SessionExpiredDialog`. Authenticated-request 401s dispatch the App event, successful logout awaits PassAuth (and any required local revocation) before `notifySessionRevoked()`, and the shared non-sensitive storage signal hard-locks other tabs. Idle keepalive is activity-gated; background polling must not keep abandoned sessions alive.
- `LoadingState` and `ErrorState` own status content and semantics, not full-viewport placement. Root bootstrap and blocking-failure branches use `FullscreenState`; shared authorization screens use the same full-screen shell. The shell centers the complete indicator/title/message/action group on both axes and uses shared motion for the loading cue and state transition; apps never return a bare state primitive or raw status text at the root.
- Text buttons preserve their complete short action label and do not shrink inside flex toolbars. When a panel action row runs out of room, wrap or stack whole controls; never solve the collision by breaking a Chinese action label character by character.
- Scrollbar chrome and the z-index ladder are owned by shared styles. Apps may own overflow geometry, not duplicate or hide the visual treatment. A table inside `ScrollArea` puts `table-viewport` on `viewportClassName` and customizes its inherited `--trada-table-viewport-max-height`; a root-only `max-height` is invalid because it does not constrain a percentage-height viewport.
- Session tokens, app-specific permissions, domain data, and production configuration never enter this package.

## Verification

From the repository root:

```bash
npm --workspace ./trada/design-system test
npm --workspace ./trada/design-system run lint
npm run lint:web
npm run build:web:apps
npm run check:architecture
```

Start with focused UI tests while iterating. Shared behavior changes also need the affected app tests and, where behavior is visual or interactive, representative desktop/narrow-screen verification. The full change-to-verification matrix is in [`docs/development.md`](../../docs/development.md).

`Field type="month"` delegates to `MonthInput`, just as `type="date"` delegates to `DateInput`. Month values stay `YYYY-MM`; the shared year/month grid owns keyboard navigation, disabled/read-only behavior and floating focus. Richer profit periods and Stoka plan ranges remain separate long-lived adapters with their own business rules. Independent DOM fixtures verify the shared contract without either app.

`@trada/ui/radio` exports `RadioGroup` for visible single-choice cards with descriptions. Login destinations and business roles supply their own options and permissions; the shared component owns disabled state, roving focus and keyboard navigation.
