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
- Business identity is visually led by the bold `客户名称 · 品类 · 产品名称` name; customer, supplier, code, and contract state remain independently scannable.
- Purchase and sale contracts have equal visual weight. Their shared business context persists across tabs, and either side can be saved without completing the other.
- Derived or preselected values use `DisplayField`, while user-selectable references continue to use `SelectField`.
- Table headers remain visible for empty operational datasets, with the shared `TableEmptyState` centered inside the table body.
- Analysis results are hidden while a changed filter is pending or failed, so old values are never labelled as the newly requested scope.
- Desktop and mobile navigation are generated from the same source and preserve capability-gated access to `权限与审计`.

## Outcome

No unresolved P0, P1, or P2 UI/UX findings remain for this release. The behavior above is covered by automated component and application regressions.
