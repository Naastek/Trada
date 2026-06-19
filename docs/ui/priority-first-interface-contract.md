# Priority-First Interface Contract

Status: active

This contract governs Trada visual work across Platform, FormDesk, Stoka and Seal. It exists so Claude Design can improve presentation while preserving operational priority, app boundaries and business behavior.

## Non-Negotiable Principles

1. Risk, exception, deadline and required action appear before general statistics.
2. Every operational page has one primary decision object above the fold.
3. Secondary metadata must be visually quieter than decision data.
4. Tables remain dense and operational; do not convert every row into cards.
5. Use progressive disclosure for explanations and source details.
6. Preserve semantic status meanings across all apps.
7. Use `@trada/ui` for business-neutral primitives.
8. Keep app-specific business components inside their app.
9. Do not add random colors, shadows, radii or themes.
10. Allowed themes remain `sage`, `blue` and `mono`.
11. Sidebar widths remain `184px` expanded and `72px` collapsed.
12. Do not change permissions, API contracts or business calculations for visual reasons.

## Golden Pages

These are the first pages Claude Design should inspect and preserve as priority-first references:

| App | Golden page | Design Mode URL |
| --- | --- | --- |
| Stoka | CoverageBoard | `http://127.0.0.1:5175/stoka/` with active view `coverage_board` |
| Stoka | FullMatrix | `http://127.0.0.1:5175/stoka/` then open `全盘透视` |
| FormDesk | draft workbench | `http://127.0.0.1:5174/formdesk/` |
| Seal | document workspace | `http://127.0.0.1:5177/seal/` |
| Platform | account management | `http://127.0.0.1:5173/account-center` then open `管理所有账号` |

## Editing Boundaries

Claude Design may tune visual hierarchy, spacing, typography, density, empty states, loading states and interaction clarity inside frontend code. Shared, business-neutral primitives belong in `frontend/packages/ui`.

Claude Design must not move directories, fork pages, create static handoff HTML, change API payloads, change permission logic, change business calculations, change persisted schemas, introduce new themes, or put app-specific business UI into `frontend/packages/ui`.
