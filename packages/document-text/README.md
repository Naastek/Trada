# @trada/document-text

`@trada/document-text` is the backend-only adapter for extracting normalized Chinese text from PDF, PNG, and JPEG documents.

Its shared invariant is deliberately narrow: validate the supported document kind at the calling application boundary, prefer embedded PDF text when it is usable, otherwise apply bounded OCR, and return extraction provenance without interpreting business fields.

Current adapter:

- Expenses uses `recognizeChinesePage` for invoice OCR while retaining its own invoice classification, railway-ticket rules, Poppler rendering, queue limits, and error mapping.

The package must not own application routes, authentication, authorization, storage, invoice rules, contract rules, database access, AI recognition, or audit behavior. Richer sends contract page images directly to Qwen and must not depend on this package as an OCR fallback. If the Expenses adapter is removed, delete this package instead of preserving a zero-consumer shared seam.
