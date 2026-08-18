# Richer 系统设置 Design QA

- visual comparison evidence was inspected locally and is intentionally not tracked in the repository
- viewport: desktop `1536 × 1024` CSS px, tablet `900 × 900`, mobile `390 × 844`
- source pixels: `1487 × 1058`; normalized to a center-cropped `1536 × 1024` comparison frame
- implementation pixels: `1536 × 1024`; CSS viewport `1536 × 1024`; device scale factor `1`
- state: Richer administrator, Qwen not configured, light theme, AI and document settings selected

## Findings

No actionable P0, P1, or P2 mismatch remains.

- Fonts and typography: the implementation keeps Trada's existing compact system typography and weight hierarchy. It is intentionally denser than the generated visual target, but labels, status, helper text, and actions retain the target hierarchy without wrapping or truncation at the checked breakpoints.
- Spacing and layout rhythm: the selected master-detail structure is preserved. The implementation uses Trada's 8 px radius and compact panel rhythm; desktop, tablet, and mobile checks showed no horizontal overflow (`scrollWidth = viewport width`).
- Colors and visual tokens: the implementation maps the target's dark-green navigation, pale active state, warm neutral canvas, warning status, and green readiness states to existing Trada tokens.
- Image quality and assets: the target contains no photographic or illustrative assets. All visible icons use the existing Lucide/Trada component path; no placeholder imagery, CSS art, or custom SVG replacement was introduced.
- Copy and content: the implementation replaces generic draft copy with concrete Richer behavior, including official API address, supported model choices, key-retention semantics, administrator-only access, server-side encryption, and capability readiness.
- Accessibility and behavior: settings categories use tab semantics, inputs have accessible labels, the key uses a password field with `autocomplete="new-password"`, disabled state is exposed, focus styles use Trada controls, and mobile actions become full-width.

Expected deviations from the visual target:

- The generated target shows a visible page title and description. Richer's shared `Page` contract keeps the title screen-reader-only because the current location is already named in navigation; this follows the Trada design-system source of truth.
- The generated target depicts an internally inconsistent state: “未配置” with a masked saved key. The implementation uses an empty key field when unconfigured and never returns a saved secret to the browser.
- The generated target uses a roomier, presentation-like vertical scale. The implementation uses Trada's compact internal-operations density while preserving the selected information architecture.

## Focused Region Review

The focused comparison covers the status strip, API address, model control, secret field, security note, and test/save actions. These details were large enough to judge typography, spacing, borders, status colors, copy, icon alignment, and control affordances; no additional focused crop was needed.

## Interaction and Runtime Checks

- Opened System Settings as an administrator.
- Entered a non-sensitive local preview key, tested the connection, and observed the success toast.
- Saved the configuration, observed the success toast, and confirmed that the secret field was cleared.
- Checked desktop, tablet, and mobile layouts.
- Checked captured console warnings/errors: none.

## Comparison History

### Pass 1

- Earlier P0/P1/P2 findings: none.
- Fixes made after comparison: none; the compact-density, hidden-page-title, and empty-unconfigured-key differences are intentional Trada product and security constraints.
- Post-fix evidence: not applicable because the first combined comparison found no actionable P0/P1/P2 issue.

## Follow-up Polish

- P3: a future mobile-specific design target could refine the category strip independently; the current responsive layout is usable and does not overflow.

## Implementation Checklist

- [x] Match the selected master-detail information architecture.
- [x] Use existing Trada tokens, controls, and icons.
- [x] Preserve administrator-only and secret-non-disclosure behavior.
- [x] Verify connection test and save feedback.
- [x] Verify desktop, tablet, and mobile rendering.

## Contract Modal Follow-up QA

- Source: user-provided contract modal screenshot, 2026-08-13.
- Viewport checked: `1440 × 1200`, purchase-contract draft state.
- Attachment and AI recognition panels share the same fieldset geometry, border, radius, title baseline, and initial height.
- AI recognition uses the light brand surface; capability labels read `视觉输入` and `Qwen`, with the standard success-color check icon when available. No OCR capability or fallback is presented.
- Contract parties, contract information, commercial terms, fulfillment settlement, and direct costs render as clearly separated form chapters.
- Existing upload, recognition, disabled, responsive, and keyboard semantics remain intact.
- P0/P1/P2 findings: none.

final result: passed
