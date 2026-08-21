# Richer role workspaces design QA

## Comparison target

- Source visual truth: `/Users/junyu/.codex/generated_images/01a01f5c-bfff-7341-a1c4-66cc32147906/exec-79f42482-e56c-4140-a26d-f9ddd18387fa.png`
- Source pixels: `1672 x 941` at the supplied density. Each role half was cropped to `836 x 941` and normalized to `910 x 1024` for equal-height comparison.
- Implementation screenshots:
  - `.codex-local/richer-role-workspaces-2026-08-21/01-cockpit.png`
  - `.codex-local/richer-role-workspaces-2026-08-21/02-intake-workbench.png`
  - `.codex-local/richer-role-workspaces-2026-08-21/03-contract-modal.png`
  - `.codex-local/richer-role-workspaces-2026-08-21/04-mobile-intake-menu.png`
  - `.codex-local/richer-role-workspaces-2026-08-21/05-mobile-cockpit.png`
- Browser viewport: desktop `1440 x 1024` CSS px and mobile `390 x 844` CSS px.
- Implementation pixels and density: desktop `1440 x 1024`, mobile `390 x 844`, device scale factor `1`.
- State: local in-memory admin actor, three active businesses covering ready, pending-entry and pending-completion states.

## Full-view comparison evidence

- Intake comparison: `.codex-local/richer-role-workspaces-2026-08-21/reference-vs-intake.png`
- Cockpit comparison: `.codex-local/richer-role-workspaces-2026-08-21/reference-vs-cockpit.png`
- Both comparison images place the normalized source crop and the browser-rendered implementation in one canvas.

## Focused region comparison evidence

- The contract-entry region was inspected separately using `.codex-local/richer-role-workspaces-2026-08-21/03-contract-modal.png` because the source places this workflow inline while the existing Richer product uses the shared modal surface.
- The modal retains the source intent: purchase/sales switch, one-file upload, AI recognition, contract identity, dates and commercial terms. It uses the existing shared Trada form and modal components rather than duplicating an inline editor.

## Required fidelity surfaces

- Fonts and typography: the implementation uses the existing Trada font stack, numeric font treatment, compact weights and line heights. Heading, metric, table and muted-copy hierarchy is consistent with the source and the current product.
- Spacing and layout rhythm: compact 8px-radius operational panels, dense tables, narrow section gaps and existing page padding match the source intent. At `1440px`, intake detail deliberately stacks below the queue so all columns remain readable; the wider source board keeps the detail beside the table.
- Colors and visual tokens: dark green shell, warm neutral canvas, white panels and semantic green/amber/red status colors use shared Trada tokens. No new hard-coded palette, gradient or decorative surface was introduced.
- Image quality and assets: the source contains no product imagery or decorative assets. All visible icons use the existing Lucide icon family; no placeholder, CSS drawing or custom SVG replacement was added.
- Copy and content: business wording distinguishes purchase contracts as cost evidence and sales contracts as revenue evidence. Page titles are intentionally `录入工作台` and `经营驾驶舱` without role names, per the user's explicit correction. Funding cost remains `待配置` because the current domain lacks a verified annual rate and occupation interval.
- Accessibility and behavior: rows are keyboard-selectable, filters have labels, the modal restores focus to its trigger, mobile navigation exposes both workspaces, and the page has no viewport-level horizontal overflow at `390px`.

## Comparison history

### Iteration 1

- [P2] Intake and cockpit lacked the source's fast search/filter seam. Fixed by adding shared `SearchField` and `SelectField` controls for task stage and risk state.
- [P2] The seven-column intake table clipped its final action column when the detail panel remained beside it at a common `1440px` viewport. Fixed with a compact table geometry and a responsive stacked detail layout below `1480px`.
- [P2] The expanded mobile menu produced a `12px` document-width overflow. Fixed by clipping horizontal paint at the existing sticky mobile header while preserving the repository's absolute drawer geometry contract.

### Iteration 2

- Post-fix desktop evidence: `01-cockpit.png` and `02-intake-workbench.png`.
- Post-fix mobile evidence: `04-mobile-intake-menu.png` and `05-mobile-cockpit.png`.
- Search empty states, risk filtering, row selection, contract-modal open/close, focus return, mobile navigation and console logs were checked in the in-app browser. Console errors: none.
- No actionable P0, P1 or P2 findings remain.

## Accepted intentional deviations

- Role names shown in the source page headers were removed by explicit user instruction. Roles only determine default entry, data scope and permission.
- The source uses illustrative financial amounts and a computed funding cost. The implementation renders the actual local data and fails closed with `待配置` instead of inventing a rate.
- The source's intake editor is inline; the implementation uses Richer's existing shared modal so the same contract workflow and design-system behavior remain consistent across entry points.

## Follow-up polish

- [P3] When production datasets become large enough to require it, add server-backed pagination to the two new workspace tables; the current local dataset does not require it.

## Final result

final result: passed
