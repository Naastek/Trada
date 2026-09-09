# @trada/contracts

Stable shared API contracts for Trada modules.

This package contains TypeScript request/response DTOs and schema-level definitions that are safe to share across package boundaries. Current sources cover PassAuth module keys and selected Platform, FormDesk, and Stoka wire contracts. Manifest-derived App keys are generated from `trada/foundation/shared/src/app-manifest.json`.

It must not contain React components, Express routes, database clients, environment loading, service implementations, repositories, app-specific runtime business logic, or CSS. Do not migrate an app API here until a concrete wire contract is stable and has real cross-package consumers.
