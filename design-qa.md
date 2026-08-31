# Role and permission editor design QA

## Comparison target

- Source visual truth: Figma audit board, `https://www.figma.com/design/UrRQXp1nTk8cq6Odla9FBD?node-id=2-2`, exported to `output/playwright/role-permission-audit/07-figma-audit-board.png`.
- Implementation evidence:
  - `output/playwright/role-permission-audit/01-account-role-permissions-overview.png`
  - `output/playwright/role-permission-audit/02-stoka-role-checkboxes.png`
  - `output/playwright/role-permission-audit/03-stoka-effective-permission-checkboxes.png`
  - `output/playwright/role-permission-audit/04-stoka-role-locked-permissions.png`
  - `output/playwright/role-permission-audit/06-mobile-role-checkboxes.png`
- State: logged-in platform administrator editing the `role-operator` account, with FormDesk and Stoka module access enabled. The captures cover the account overview, role selection, editable effective permissions, protected role-controlled permissions, and the narrow-screen role layout.

## Viewport and normalization

- Source board: 5580 × 1580 px at the Figma export density.
- Desktop implementation: 1280 × 720 px screenshots from a 1280 × 720 CSS viewport at device scale factor 1.
- Mobile implementation: 390 × 844 px screenshot from a 390 × 844 CSS viewport at device scale factor 1.
- The board uses the implementation captures at their native aspect ratios. Comparison was made against the matching embedded panel rather than against the whole board canvas, so board padding and labels do not affect the judgment.

## Full-view comparison evidence

The desktop overview and Stoka panels preserve the approved compact operations-tool hierarchy: account context first, App sections second, role cards before effective permissions, and action feedback kept inside the editing workflow. The mobile capture collapses the role grid to one column without changing the control order or hiding the permission model.

## Focused region comparison evidence

- Role selection: the Figma panel and implementation both use native radio controls inside full-width selectable cards. Only one role can be active for an App.
- Effective permissions: editable permissions use checkboxes with 44 px minimum row height; role-controlled permissions remain checked and disabled with an adjacent lock explanation.
- Responsive layout: the 390 px capture keeps role labels, descriptions, and radio controls readable without horizontal overflow.

## Required fidelity surfaces

- Fonts and typography: the implementation uses the existing Trada UI font stack and type hierarchy shown in the approved board. Labels, descriptions, and locked-state explanations wrap without clipping or truncation.
- Spacing and layout rhythm: the 8 px-radius, table-first Trada design language is preserved. Role cards use a 54 px minimum height; permission rows use a 44 px minimum height; desktop and mobile gaps match the approved board.
- Colors and visual tokens: selection, border, muted copy, protected state, and focus styling continue to use the shared Trada tokens. No App-specific color system was introduced.
- Image quality and asset fidelity: this workflow contains no photographic or illustrative assets. Existing Lucide icons and browser-native semantic radio/checkbox glyphs are crisp at the captured density; no placeholder or CSS-drawn asset substitutes were introduced.
- Copy and content: labels consistently distinguish App access, App role, effective permissions, editable overrides, and permissions controlled only by the selected role.

## Findings

- No actionable P0, P1, or P2 visual mismatch remains against the approved audit board.
- The implementation now also exposes the one-role-per-App rule through `aria-describedby`, keeps native keyboard selection behavior, and locks touch-target and 390 px layout requirements with regression tests. These additions do not change the approved visual result.

## Open questions

- None for the approved FormDesk and Stoka scope. Seal and Richer remain connection-diagnostic states in this isolated local acceptance environment and were not represented as editable role catalogs in the approved board.

## Comparison history

- Initial comparison: no actionable P0/P1/P2 visual difference was found because the Figma audit board was explicitly approved as a post-implementation visual baseline built from the captured role-and-permission flow.
- Accessibility hardening after approval: added the programmatic single-role description and regression coverage for keyboard selection, 44 px permission rows, and the narrow-screen single-column role layout.
- Release review hardening: changed the module-status summary to identify the authoritative saved Stoka role explicitly, and connected every protected permission reason to its disabled checkbox through `aria-describedby`.
- Post-fix evidence: the focused frontend tests and existing matching desktop/mobile implementation captures confirm that the semantic changes did not alter layout or styling.

## Implementation checklist

- [x] Per-user App role is visible and editable as a single choice.
- [x] Effective permissions are visible as checkboxes.
- [x] Role-controlled permissions are visibly locked and explained.
- [x] Keyboard and screen-reader semantics are covered.
- [x] Desktop and 390 px layouts are covered.
- [x] Focused frontend, backend, build, lint, boundary, and architecture checks pass.

final result: passed

---

# Richer business-map and contract-closure design QA

## Comparison target

- Source visual truth: the user-provided Richer sidebar capture at `/var/folders/_y/63mhj5m95j1_7zx_dkfws6780000gn/T/codex-clipboard-ea0aa4b9-6c9c-482b-9bcc-16a562e77143.png` and the approved information-architecture audit board at `https://www.figma.com/board/sRwmJZtKo2CQ9ctmypcAqx`.
- Desktop implementation: `/tmp/richer-ia-audit/implementation-desktop-final.png`.
- Mobile implementation: `/tmp/richer-ia-audit/implementation-mobile-final.png`.
- Combined comparison input: `/tmp/richer-ia-audit/reference-implementation-comparison.png`.
- State: logged-in local Richer administrator viewing the closure-gap filter and a concrete business that lacks a purchase contract.

## Viewport and density

- Desktop: 1440 × 1000 CSS pixels, device scale factor 1.
- Mobile: 390 × 844 CSS pixels, device scale factor 1.
- The desktop comparison scales the original 390 × 1136 sidebar capture to the implementation height and places both images in one input. This keeps the original navigation density visible while allowing the new information architecture and business detail to be judged together.

## Full and focused comparison

- The original dark-green Richer shell, grouped navigation, compact controls, muted canvas, 8 px operational surfaces, and Lucide icon language remain intact.
- Five duplicate top-level operational destinations were consolidated into `业务地图` and `全局台账`; `待办` no longer appears as an unexplained destination.
- The focused business detail makes the contract gap actionable in context: purchase and sale direction states, confirmed relationship count, executable pair count, and the scope warning are visible together.
- The 390 px layout changes the hierarchy to a drill-down path, keeps the selected business detail ahead of the tree, and has no horizontal document overflow (`scrollWidth = innerWidth = 390`).

## Interaction and console checks

- Historical `view=tasks` links normalize to `view=business&filter=closure-gaps`; unrelated query parameters and hashes are retained.
- Historical contract, order, and settlement destinations normalize to the matching `全局台账` internal tab.
- Detail tabs support click and ArrowLeft/ArrowRight keyboard navigation, and the URL preserves the selected business and tab through reload.
- The orders tab exposes both `登记订单` and `录入运费`; freight entry is locked to the current business and cannot select another business's order.
- Browser console check after desktop and mobile flows: no errors or warnings.

## Comparison history and findings

- Initial source: repeated top-level functions made intake location and `待办` meaning unclear.
- IA pass: consolidated intake under the business hierarchy and retained cross-business ledgers as query/audit views.
- Closure pass: added server-derived contract-direction and relationship states without implying quantity, product, price, or period coverage.
- Final correction: restored the deal-scoped freight entry and moved the actionable missing-document, contract-review/restore, exact settlement-gap, and open-settlement flows into the selected business. Global-ledger links now target their matching internal tab, and the relationship action only offers currently executable counterpart contracts.
- Independent re-review found no blocking issue after those corrections. Focused regression tests cover the exact settlement-period prefill, executable counterpart filtering, deal-scoped freight, and matching global-ledger navigation.
- Final browser pass used a fresh page after the last code change and reported no console errors or warnings; the desktop/mobile screenshots and combined comparison input were recaptured from that state.
- No actionable P0, P1, or P2 visual mismatch remains within the approved Trada design-system scope.

final result: passed
