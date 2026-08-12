# @trada/document-text

`@trada/document-text` is the backend-only adapter for extracting normalized Chinese text from PDF, PNG, and JPEG documents.

Its shared invariant is deliberately narrow: validate the supported document kind at the calling application boundary, prefer embedded PDF text when it is usable, otherwise apply bounded OCR, and return extraction provenance without interpreting business fields.

Long-lived adapters:

- Expenses uses `recognizeChinesePage` for invoice OCR while retaining its own invoice classification, railway-ticket rules, Poppler rendering, queue limits, and error mapping.
- Richer uses `extractDocumentText` before contract recognition while retaining its own upload validation, page limits, contract-field interpretation, permissions, and DeepSeek configuration.

The package must not own application routes, authentication, authorization, storage, invoice rules, contract rules, database access, AI recognition, or audit behavior. If either adapter is removed, run the remaining application's focused tests and delete this package instead of preserving a one-consumer shared seam.
