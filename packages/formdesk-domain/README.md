# FormDesk Domain

This package owns pure FormDesk raw-input parsing used by both the web and API adapters.

It deliberately excludes React, Express, database access, PDF generation, authentication, permissions, and I/O. It is not a cross-application package: keep FormDesk-specific business rules here unless a separate boundary review establishes a safe multi-application owner.
