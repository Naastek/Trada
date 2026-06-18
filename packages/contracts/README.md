# @trada/contracts

Shared API contract placeholders for Trada modules.

This package is for TypeScript request/response DTOs and future schema definitions that are safe to share across package boundaries. It must not contain React components, Express routes, database clients, environment loading, service implementations, repositories, app-specific runtime business logic, or CSS.

Initial files are intentionally minimal. Do not migrate existing app API behavior here until a concrete contract is stable and cross-package reuse is required.
