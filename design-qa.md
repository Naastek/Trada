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

# Seal Feishu multi-attachment batch workspace design QA

## Comparison target

- Approved source mock: `/Users/junyu/.codex/generated_images/01a05c13-19ec-7d90-8262-260e686a64d2/exec-a2bc2fbd-a457-4c12-bbba-05cbb074a4c8.png`.
- Desktop implementation: `/Users/junyu/.codex/visualizations/2026/09/01/01a05c13-19ec-7d90-8262-260e686a64d2/seal-batch-final-desktop.png`.
- Independent-output result: `/Users/junyu/.codex/visualizations/2026/09/01/01a05c13-19ec-7d90-8262-260e686a64d2/seal-batch-final-output.png`.
- Mobile implementation: `/Users/junyu/.codex/visualizations/2026/09/01/01a05c13-19ec-7d90-8262-260e686a64d2/seal-batch-final-mobile.png`.
- State: local Seal design mode with one Feishu approval containing three PDF attachments; attachment 2 receives both a normal stamp and a seam stamp before all three attachments are batch-archived.

## Viewport and normalization

- Desktop browser acceptance used a 1280 × 720 CSS viewport after resetting temporary viewport overrides.
- Mobile acceptance used a temporary 390 × 844 CSS viewport and was reset afterward.
- The approved mock and desktop implementation were inspected together in one comparison input. The implementation intentionally keeps Seal's existing compact Trada shell, PDF workspace, typography, tokens, and 8 px operational surfaces instead of copying the mock's illustrative chrome.

## Full and focused comparison

- The approved hierarchy is preserved: attachment selector first, PDF workspace and approval/tools second, batch progress and actions last.
- All three attachments remain visible in a horizontal top selector with distinct pending, editing, completed, and archived states; the selected attachment has the strongest border without introducing a new color system.
- The existing multi-layer PDF editor remains the source for normal stamps and seam stamps, so the batch feature does not fork or simplify the established Seal placement controls.
- Batch progress and the three primary actions fit in the first desktop viewport. At 390 px the selector scrolls horizontally, the workspace stacks vertically, and the footer remains reachable in normal document flow without horizontal page overflow.
- Final output is intentionally shown in a focused completion modal rather than the mock's persistent right column. It lists three separately named PDF downloads and explicitly states that one PDF is generated per attachment.

## Interaction, accessibility, and console checks

- Switched among all three attachments and confirmed the `case` query parameter follows the selected file while unrelated `source=design` state remains intact.
- Added two seal layers to one attachment, saved through attachment switching, completed the attachment, and confirmed progress changed to `3 / 3` before batch finalization became available.
- Ran batch finalization and confirmed exactly three distinct `*-已盖章.pdf` download links; the URL returned to `view=archive` and retained the unrelated query parameter.
- The selector uses tab semantics and automated coverage verifies ArrowLeft/ArrowRight/Home/End focus movement plus Enter/Space activation.
- Fresh-load logs after the final code change contain no new warnings or errors. One earlier Vite hot-reload error belonged to concurrent edits in the unrelated shared checkbox file and did not recur after the final reload.

## Findings

- No actionable P0, P1, or P2 visual mismatch remains within the approved Seal batch-workspace scope.
- The implementation adds fail-closed product behavior not visible in the mock: editing a completed attachment reopens it, stale batch responses cannot enable finalization, multi-attachment batches cannot be individually closed, and transfer acts on the entire batch.

final result: passed

---

# Richer hierarchy and management-view usability QA

## Comparison target

- Before captures: `/tmp/richer-usability-audit-20260831/01-business-map-before.png`, `/tmp/richer-usability-audit-20260831/02-operating-ledger-before.png`, `/tmp/richer-usability-audit-20260831/03-price-calendar-before.png`, and `/tmp/richer-usability-audit-20260831/04-dashboard-before.png`.
- Final captures: `/tmp/richer-usability-audit-20260831/05-business-map-after.png`, `/tmp/richer-usability-audit-20260831/06-operating-summary-after.png`, `/tmp/richer-usability-audit-20260831/07-price-timeline-after.png`, `/tmp/richer-usability-audit-20260831/08-dashboard-after.png`, and `/tmp/richer-usability-audit-20260831/09-business-map-mobile-after.png`.
- Combined before/after inputs: `/tmp/richer-usability-audit-20260831/10-business-map-comparison.png`, `/tmp/richer-usability-audit-20260831/11-operating-comparison.png`, `/tmp/richer-usability-audit-20260831/12-price-comparison.png`, and `/tmp/richer-usability-audit-20260831/13-dashboard-comparison.png`.
- State: logged-in local Richer administrator with one customer group, one business portfolio, and three distinguishable contract-attention examples.

## Viewport and normalization

- Desktop captures use a 1280 × 720 CSS viewport at device scale factor 1.
- Mobile validation uses a 390 × 844 CSS viewport; the full-page capture is 390 × 909 pixels.
- Each desktop before/after pair was placed side by side at the same viewport and state category before judging hierarchy, density, labels, and visual regressions.

## Numbered findings

1. Business hierarchy: fixed `客户集团 → 业务组 → 具体业务` copy now matches the rendered tree. A customer-group row exposes an icon-only contextual plus whose accessible name states that it creates a business portfolio under that group; a portfolio row exposes the corresponding plus for a concrete business. The contextual concrete-business modal renders its customer group and portfolio as locked display fields, so the selected parent cannot drift.
2. Summary versus ledger: the former `经营台账` view is now `经营汇总`. Its visible hint says that it aggregates current-progress or full-cycle results by concrete business, while contract, order, and reconciliation records remain in `全局台账`. The two destinations no longer imply duplicate record ledgers.
3. Contract attention: the filter is visibly `全部业务 / 需补合同`; its explanation names the three included conditions—missing purchase contract, missing sale contract, or no currently executable purchase/sale relationship. The previous user-facing `闭环缺口` wording is absent.
4. Price view: `价格时间轴` explicitly identifies the existing Gantt-like view. Both the panel hint and timeline description state that bars show price-effective date ranges, not order progress or scheduling; draft-only evidence is excluded with an actionable empty state.
5. Dashboard density: the default view contains only three result cards and one `需关注业务` table. Financing assumptions, snapshot-generation language, raw calculation evidence, and maintenance actions are absent from the default workspace. Customer comparison, composition, margin trend, cash timeline, peak-cash components, and excluded-event reasons remain available under one closed `查看分析明细` disclosure, so the concise first screen does not remove financial traceability; reporting rebuild moved to `系统设置`.
6. Responsive and accessible behavior: the 390 px business-map state has `scrollWidth = innerWidth = 390`; the two view/filter control groups stack without document overflow. Contextual plus buttons have full accessible names, and the detail disclosure opens through its semantic summary control.
7. Permission closure: `系统设置` follows the two independent backend capabilities. An administrator can manage Qwen API settings; a finance user with reporting-rebuild permission but no API-settings permission sees only `经营分析数据维护`, and the frontend does not request the protected API-settings endpoint.

## Interaction and console checks

- Expanded the customer group and confirmed separate contextual controls for creating a business portfolio and a concrete business.
- Opened the concrete-business modal from the portfolio row and confirmed both parent fields were fixed to the selected hierarchy.
- Switched from `业务地图` to `经营汇总`, then to `全局台账 → 合同 → 价格时间轴`.
- Opened `查看分析明细` and confirmed the deferred charts and data states render on demand.
- Repeated the mobile business-map check at 390 px and reset the temporary viewport afterward.
- Fresh-load browser console check after the final code change: no errors or warnings.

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
