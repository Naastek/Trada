# Richer navigation and business-workspace design QA

This record covers the Richer navigation, business center, back-to-back contract flow, and management-analysis filters changed in the current release.

## Review sources

- [Richer UI implementation](frontend/apps/richer/src/App.tsx)
- [Richer interaction regressions](frontend/apps/richer/src/App.test.tsx)
- [Richer application styles](frontend/apps/richer/src/styles.css)
- [Trada UI Design System](docs/ui/trada-ui-design-system.md)

## Reviewed journeys

- Desktop expanded and collapsed navigation at a 1280 × 800 CSS viewport.
- Mobile navigation at a 900 px viewport.
- Business creation and active-business editing.
- Purchase-only, sale-only, and back-to-back contract draft creation.
- Direct-cost entry and sealed-contract/supporting-file upload.
- Customer, month, and product analysis filtering, including loading and failure states.

## Findings and accepted behavior

- Navigation keeps the shared `AppShell` visual language and the three stable groups `经营决策`, `业务作业`, and `资料与治理`; no navigation group is named `健康`.
- `执行与成本` is now `订单`, while the route and permission boundary remain unchanged.
- Business identity is visually led by the bold `客户集团 · 品类 · 产品名称` name; customer counterparties, suppliers, code, and contract state remain independently scannable.
- Purchase and sale contracts have equal visual weight. Their shared business context persists across tabs, and either side can be saved without completing the other.
- Derived or preselected values use `DisplayField`, while user-selectable references continue to use `SelectField`.
- Table headers remain visible for empty operational datasets, with the shared `TableEmptyState` centered inside the table body.
- Analysis results are hidden while a changed filter is pending or failed, so old values are never labelled as the newly requested scope.
- Desktop and mobile navigation are generated from the same source and preserve capability-gated access to `权限与审计`.

## Outcome

No unresolved P0, P1, or P2 UI/UX findings remain for this release. The behavior above is covered by automated component and application regressions.

## AI contract recognition configuration

- Compared against the supplied add-contract screenshot and the current Trada form, modal, token, and responsive conventions.
- Verified the configured and unconfigured Qwen states, explicit AI labelling, paste-text guidance, in-progress feedback, recoverable errors, evidence and confidence display, and one-click application into the active purchase or sale contract draft.
- Verified the complete recognition journey in the local browser at desktop width and at 375 × 812. The mobile layout has no horizontal overflow, the evidence list collapses to one column, and primary actions remain reachable.
- Verified that applying recognition populates contract number, dates, quantity, unit price, tax rate, settlement dates, and direct costs without silently saving the contract.
- Verified the contract source switch between paste text and file upload. PDF pages, PNG, and JPEG uploads expose direct Qwen visual-input progress and provenance; unsupported, unreadable, oversized, or over-page-limit files return recoverable guidance without silently calling recognition or saving a contract. No OCR fallback is shown or used.

Final result: passed. No unresolved P0, P1, or P2 findings remain for the AI contract recognition configuration.

## Contract attachment selected state — 2026-08-13

- Source visual truth: `/var/folders/_y/63mhj5m95j1_7zx_dkfws6780000gn/T/codex-clipboard-58134fb9-598a-4a4c-aac3-f6d966087794.png` (1440 × 358 px, cropped desktop state).
- Browser-rendered implementation: `.codex-local/richer-upload-qa/selected-contract-final.png` (1280 × 720 px at a 1280 × 720 CSS viewport, device scale factor 1).
- Compared state: the add-contract modal after selecting one PDF attachment. The source is a cropped defect report rather than a target composition, so the comparison is limited to the attachment control's copy, selected-state color, spacing, typography, and icon treatment.
- Full-view evidence: the selected attachment area uses the existing Trada typography, spacing, radius, and upload icon while changing to the semantic brand-soft background and brand border. No image assets are involved.
- Focused evidence: a separate crop was unnecessary because the complete control, status copy, and filename are legible in the full 1280 px capture.
- Browser interaction: opened 合同台账 → 新增合同, selected `/private/tmp/本地验收合同.pdf` through the real file chooser, and inspected the resulting DOM and computed styles. The control rendered `已选择合同` plus the complete filename, did not render `选择、拖拽或粘贴合同`, used `rgb(230, 239, 233)` background, and produced no browser console errors.
- Comparison history: the supplied source exposed two P1 issues—no persistent selected-state color and simultaneous action/filename copy. The implementation adds the selected class and switches the instruction according to file state; the post-fix browser capture confirms both issues are resolved.
- Required fidelity surfaces: typography and layout stay on shared Trada primitives; colors use existing brand tokens; copy now reflects the current state; no raster or custom decorative assets are present; the complete filename remains visible without truncation.

Final result: passed

## Contract recognition result and nested master-data modal — 2026-08-14

- Source visual truth: `/var/folders/_y/63mhj5m95j1_7zx_dkfws6780000gn/T/codex-clipboard-1fcf4778-f611-4563-9d4a-7cd3bb9ed9c6.png` (688 × 2002 px).
- Browser-rendered implementation: `/Users/junyu/.codex/visualizations/2026/08/13/019ffb7b-306f-7b73-96bc-6ccb8cf17693/richer-contract-recognition-implementation.png` (688 × 1410 px from a 688 × 1970 CSS viewport, device scale factor 1). The browser surface capped the captured content height; comparison therefore uses the complete visible upload and AI result region rather than claiming equal full-page height.
- Normalized comparison: `/Users/junyu/.codex/visualizations/2026/08/13/019ffb7b-306f-7b73-96bc-6ccb8cf17693/richer-contract-recognition-comparison.png` (source and implementation placed side by side at their native 688 px width; the shorter implementation capture is padded without scaling).
- State: contract/addendum mode, real four-page user PDF selected, local deterministic recognition response loaded, matched own entity and supplier selected automatically, and recognized fields applied to the underlying draft.
- Full-view evidence: the result is directly below and visually connected to the AI fieldset, spans the full modal width, and keeps upload, recognition, identity matching, evidence, and the underlying form in one vertical workflow. Compared with the source, warnings are grouped into two short lines and evidence uses a compact two-column grid instead of long explanatory copy and stacked cards.
- Focused region evidence: the AI result is fully legible in the implementation capture, so no additional crop was needed. The separate nested-modal capture at `/Users/junyu/.codex/visualizations/2026/08/13/019ffb7b-306f-7b73-96bc-6ccb8cf17693/richer-contract-nested-counterparty-modal.png` verifies the requested second-layer supplier creation state.
- Primary interactions tested: selected contract, quotation, and order modes; uploaded the supplied PDF through the real file chooser; recognized and applied fields; opened and dismissed the nested supplier modal with Escape; confirmed the outer contract modal and recognition state remained; checked 375 × 812 portrait and 844 × 390 landscape without body overflow.
- Console check: no browser console errors after the final recognition and apply flow.

### Findings

- No actionable P0, P1, or P2 differences remain. The implementation preserves the Trada type scale, shared controls, semantic color tokens, Lucide iconography, compact 8 px rhythm, visible labels, disabled states, and modal focus behavior.
- P3 accepted: the source and final implementation show different sample company names and field counts because the local fixture is deterministic and not a claim about the live Qwen result. This does not alter hierarchy, layout, or interaction fidelity.

### Comparison history

- Initial source findings: the result was visually detached from the AI trigger, warnings repeated one line per missing field, identity cards consumed most of the vertical space, and master-data creation expanded inside the existing modal.
- Fixes made: moved the result below the AI block as a full-width connected panel, grouped warnings, used a compact evidence grid, automatically selected deterministic master-data matches, and moved creation into a higher-layer shared Modal.
- Post-fix evidence: the side-by-side normalized comparison shows the connected full-width panel and reduced copy; the nested-modal capture shows the foreground supplier form over the preserved contract workflow.

Final result: passed
