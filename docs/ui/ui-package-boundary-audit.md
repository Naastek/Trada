# UI Package Boundary Audit

> 历史审计快照：本文记录 A5/A9 阶段当时的三主题实现。当前实现已移除 `@trada/ui/theme`、`ThemeChoiceGroup`、账号级主题存储和 `data-theme` 分支，统一只使用共享松石绿 token；当前规范以 `trada-ui-design-system.md` 为准。

## 1. Summary

`frontend/packages/ui` is already the intended shared UI foundation for Trada. It exports generic controls, forms, layout helpers, surfaces, shell chrome, auth screens, app switching, themes, and motion primitives. Stoka has the strongest adoption through `frontend/apps/stoka/src/components/Primitives.ts`, which re-exports shared primitives and keeps Stoka-specific business components local.

The main risks are uneven stylesheet adoption and duplicated token definitions:

- Stoka imports the full `@trada/ui/styles.css` and layers Stoka styles on top.
- FormDesk imports only shared foundation and shell styles because full shared component styles would conflict with its app-local document/workspace layout.
- Platform does not import `@trada/ui/styles.css`; it duplicates many foundation tokens and theme rules in `frontend/apps/platform/src/styles.css`.

No broad visual rewrite was performed in A5.

## 2. Current `frontend/packages/ui` Map

| Area | Files | Exports | Consumers | Risk |
|---|---|---|---|---|
| App switch metadata | `frontend/packages/ui/src/appSwitch.ts` | `TRADA_APP_SWITCH_OPTIONS`, `appSwitchOptionsFor` | Platform, FormDesk, Stoka navigation | Low |
| Theme model | `frontend/packages/ui/src/theme.ts` | `ThemeMode`, `THEME_MODES`, `DEFAULT_THEME_MODE`, `TRADA_THEME_OPTIONS`, `isTradaThemeMode` | Platform, FormDesk, Stoka | Low |
| Controls | `frontend/packages/ui/src/controls.tsx` | `Button`, `ButtonLink`, `IconButton`, `TextAction` | Stoka via `Primitives`, FormDesk shell/actions, direct app imports | Medium: Platform still handwrites primitive button markup. |
| Choice select | `frontend/packages/ui/src/choiceSelect.tsx` | `ChoiceSelectMenu`, `ChoiceSelectField`, `ChoiceSelectControl` | Stoka forms/tables, shared `SelectField` | Low |
| Forms | `frontend/packages/ui/src/form.tsx` | `Field`, `SelectField`, `DateInput`, `FormGrid`, `FilterGrid`, `FormActions`, `FormSummary` | Stoka via `Primitives`; partial FormDesk/Platform CSS class compatibility | Medium: FormDesk intentionally keeps app-local form grid layout. |
| Layout | `frontend/packages/ui/src/layout.tsx` | `Stack`, `PageActions`, `RowActions`, `TableActions`, `ChipList`, `Chip` | Stoka via `Primitives`; app CSS class usage elsewhere | Medium |
| Surfaces | `frontend/packages/ui/src/surfaces.tsx` | `Page`, `Panel`, `CollapsiblePanel`, `Modal`, `ModalActions` | Stoka pages, Stoka/App session modal, some FormDesk/Platform class equivalents | Medium: FormDesk and Platform still use app-local panel/workspace markup. |
| Shell | `frontend/packages/ui/src/shell.tsx` | `AppSwitchMenu`, `SidebarCollapseButton`, `ThemeChoiceGroup`, `PermissionDebugFloatingNotice` | FormDesk and Stoka; Platform uses shared app switch metadata but has local theme panel/shell markup | Medium |
| Auth screens | `frontend/packages/ui/src/authScreens.tsx` | `PassAuthRedirectScreen`, `AccessDeniedScreen` | FormDesk and Stoka | Low |
| Motion | `frontend/packages/ui/src/motion.tsx`, `frontend/packages/ui/src/motion.css` | `ContentRefreshTransition`, `MotionSurface`, `MotionList`, duration tokens, motion CSS | All app entry points import `@trada/ui/motion.css`; Platform/Stoka/FormDesk use motion components | Low |
| Styles | `frontend/packages/ui/src/styles.css`, `styles/foundation.css`, `styles/components.css`, `styles/shell.css` | full stylesheet and sub-entry exports | Stoka full import, FormDesk partial import, Platform not importing shared CSS | High: token drift risk remains in app CSS. |

## 3. Shared UI Candidates

| Component/pattern | Current location | Recommended location | Reason | Migration risk |
|---|---|---|---|---|
| Platform primitive buttons and icon buttons | `frontend/apps/platform/src/App.tsx`, `frontend/apps/platform/src/routes/*.tsx`, `frontend/apps/platform/src/components/*.tsx` | `@trada/ui/controls` | Business-agnostic controls already exist. | Medium: needs careful visual comparison in account-center workflows. |
| Platform theme picker | `frontend/apps/platform/src/App.tsx` local `ThemePanel` | `@trada/ui/shell` `ThemeChoiceGroup` | Same allowed themes and swatch behavior as FormDesk/Stoka. | Low |
| Platform panels/empty/error text states | `frontend/apps/platform/src/routes/*.tsx`, `frontend/apps/platform/src/styles.css` | `@trada/ui/surfaces` plus future generic state components | Account-center page chrome is generic, although content is business-specific. | Medium |
| Generic Empty/Error/Skeleton states | `frontend/apps/stoka/src/components/states/*` | `frontend/packages/ui` after API is agreed | These are business-agnostic state surfaces used by many Stoka pages and likely useful in Platform/FormDesk. | Medium: current class names and compact density must be preserved. |
| Confirm dialog wrapper | `frontend/apps/stoka/src/components/ConfirmDialog.tsx` | Possibly `frontend/packages/ui` later | Generic confirmation modal on top of shared `Modal`. | Medium: danger confirmation copy/threshold semantics should stay app-configurable. |
| InfoPopover | `frontend/apps/stoka/src/components/InfoPopover.tsx` | Possibly `frontend/packages/ui` later | Generic help popover if Platform/FormDesk need the same interaction. | Low |

## 4. App-local Components That Should Stay Local

### Stoka-local

| Component/pattern | Reason to stay local | Risk if moved to frontend/packages/ui |
|---|---|---|
| `TableSystem` / `DataTable` / `MatrixTable` | Encodes Stoka table density, filters, bulk actions, and matrix behavior tied to supply-chain pages. | Would turn `frontend/packages/ui` into a business-table framework before cross-app requirements are proven. |
| `CoverageBadge`, `StatusCell`, coverage classes/tokens | Encodes coverage thresholds and supply risk semantics. | Other apps may misuse coverage risk colors for unrelated states. |
| `DrillDrawer`, `MiniTimeline` | Current usage is coverage/matrix/workbench drilldown. | Moving now would freeze Stoka-specific terms into the shared package. |
| `ImportFlow`, `useXlsxImport` | Stoka-specific Excel import workflow and validation flow. | FormDesk import/export flows differ and should not inherit Stoka assumptions. |
| `ShipmentSummaryStrip`, `SummaryStrip`, `StatGrid` | Current semantics are inventory/shipment/workbench summaries. | May over-generalize operational metric cards too early. |
| `CustomerContextBar`, customer/product supply priority UI | Stoka customer scope and product-substitution semantics. | Would violate package boundary by carrying Stoka domain language into shared UI. |

### FormDesk-local

| Component/pattern | Reason to stay local | Risk if moved to frontend/packages/ui |
|---|---|---|
| `DocumentPreview` | Deeply tied to pickup/delivery document layout, editable fields, signature layers, and PDF preview. | Would put FormDesk document semantics in the shared UI package. |
| Draft workstation layout in `App.tsx` | FormDesk-specific document input, recognition, preview, signing, and export workflow. | Shared UI would inherit document-workstation constraints. |
| Signature/stamp panels and signing preset preview | FormDesk account/signature business behavior. | Would mix app-specific signing data with generic UI. |
| FormDesk master-data forms/tables | Tied to FormDesk resources such as customers, subjects, upstream companies, contracts, warehouses, and signing presets. | Would make `frontend/packages/ui` responsible for FormDesk data shapes. |

## 5. Duplicated UI Patterns

### Duplication: Foundation Tokens and Theme CSS

- Found in: `frontend/packages/ui/src/styles/foundation.css`, `frontend/apps/platform/src/styles.css`, `frontend/apps/formdesk/src/App.css`, `frontend/apps/stoka/src/styles/trada-redesign.css`.
- Existing shared alternative: `@trada/ui/styles.css` or `@trada/ui/styles/foundation.css`.
- Recommended fix: Keep current imports for A5. Later, normalize Platform to import shared foundation/styles first, then remove duplicate token blocks only after visual regression checks.
- Safe to fix now: no

### Duplication: Primitive Button Markup

- Found in: Platform routes/components and many FormDesk app sections use direct `primary-button`, `secondary-button`, `danger-button`, and `icon-button` class markup.
- Existing shared alternative: `@trada/ui/controls`.
- Recommended fix: Migrate one page at a time, starting with Platform theme/account-center buttons or a small FormDesk settings action row.
- Safe to fix now: no

### Duplication: Panel / Workspace / Form Grid Classes

- Found in: `frontend/packages/ui/surfaces`, Platform app CSS/markup, FormDesk `App.tsx`/`App.css`, and Stoka page layouts.
- Existing shared alternative: `@trada/ui/surfaces`, `@trada/ui/form`, `@trada/ui/layout`.
- Recommended fix: Do not force FormDesk into full shared component styles yet. Use Stoka as the golden path and migrate Platform gradually.
- Safe to fix now: no

### Duplication: Theme Picker

- Found in: `@trada/ui/shell` `ThemeChoiceGroup`, FormDesk settings, Stoka settings, and Platform local `ThemePanel`.
- Existing shared alternative: `ThemeChoiceGroup`.
- A9 status: completed. Platform `ThemePanel` now renders `ThemeChoiceGroup` from `@trada/ui/shell`.
- Recommended next fix: Keep Platform's local theme CSS until the app adopts a shared stylesheet entry point; the shared component uses compatible class names.
- Safe to fix now: completed for the local control markup

### Duplication: Coverage Tokens

- Found in: `frontend/apps/stoka/src/styles/statusTokens.css` and `frontend/apps/stoka/src/styles/trada-redesign.css`.
- Existing shared alternative: none; coverage is Stoka-local.
- Recommended fix: Consolidate Stoka coverage tokens into one Stoka style entry before considering any shared token promotion.
- Safe to fix now: no

## 6. Theme and Token Risks

- Theme names outside `sage | blue | mono`: not found in the A5 scans. The shared `ThemeMode` restricts allowed themes to `sage`, `blue`, and `mono`.
- Hardcoded colors: present in shared foundation and app styles. This is expected in token definition files but risky when duplicated across app styles.
- Duplicated CSS variables: present across Platform, FormDesk, Stoka, and `frontend/packages/ui`. Platform is the most obvious drift risk because it duplicates foundation tokens without importing `@trada/ui/styles.css`.
- App-local overrides of global tokens: present in FormDesk and Stoka by design; FormDesk comments explicitly avoid importing the shared component-layout layer because of layout leakage.
- Inconsistent sidebar width: no value mismatch found. `--sidebar-width: 184px` and `--sidebar-collapsed-width: 72px` are repeated in shared CSS and app styles/tests.
- Inconsistent collapsed sidebar width: no value mismatch found, but the duplication means future changes must touch multiple files or centralize the token.
- Stoka coverage tokens: duplicated within Stoka styles (`statusTokens.css` and `trada-redesign.css`), with different values. Keep them app-local but consolidate before expanding the design system.

## 7. Recommended Design System Implementation Order

1. Confirm tokens and allowed themes.
2. Confirm `frontend/packages/ui` style entry points.
3. Normalize shared primitives.
4. Keep business components app-local.
5. Implement one golden page first, preferably Stoka shipment page.
6. Expand page by page.

Practical next order for this repo:

1. Decide whether Platform should import `@trada/ui/styles.css` or only selected shared substyles.
2. Replace Platform local `ThemePanel` with `ThemeChoiceGroup`. Completed in A9 for the control markup.
3. Convert a small Platform button/action row to `@trada/ui/controls`.
4. Consolidate Stoka coverage tokens inside Stoka CSS.
5. Evaluate whether Stoka `EmptyState`, `ErrorState`, and `Skeleton` should move to `frontend/packages/ui`.

## Phase A9 - UI Package Boundary Improvement

Platform's account-scoped theme picker now uses `ThemeChoiceGroup` from `@trada/ui/shell` while preserving the existing `sage | blue | mono` modes, account-level persistence, and local visual classes. No Platform shell layout, routing, login, account-center logic, or shared stylesheet import strategy was changed.

Validation:

- Focused TDD check: `npm --workspace ./frontend/apps/platform run test:run -- src/App.test.tsx -t "renders PassAuth theme choices through the shared shell component"` failed before the import/usage existed, then passed after the swap.
- `npm run check:boundaries`: passed.
- `node --check scripts/check-boundaries.mjs`: passed.
- `npm --workspace ./frontend/apps/platform run test:run`: passed.
- `npm --workspace ./frontend/apps/platform run build`: passed.
- `git diff --check`: passed.

## 8. Do Not Do

- Do not copy Claude Design HTML directly.
- Do not add random CSS variables per page.
- Do not add unsupported themes.
- Do not move Stoka business components into `frontend/packages/ui` just because they are reusable inside Stoka.
- Do not rewrite all pages at once.
- Do not make FormDesk import the full shared component stylesheet without checking its document-workstation layout.
- Do not move FormDesk document/signature/PDF components into `frontend/packages/ui`.
