# @trada/document-text

`@trada/document-text` is the backend-only adapter for extracting normalized Chinese text and bounded visual evidence from PDF, PNG, and JPEG documents.

Its shared invariant is deliberately narrow: validate the supported document kind at the calling application boundary, prefer usable embedded PDF text page-by-page, otherwise apply bounded OCR, and return provenance without interpreting business fields. `extractDocumentEvidence` returns each page's original visual PNG plus positioned native-text fragments or OCR words. OCR may preprocess a private copy, but every returned region is scaled into the returned PNG's pixel coordinates. Native PDF regions have `confidence: 1`; OCR regions expose Tesseract's 0–1 confidence, so callers can require human review instead of treating an uncertain result as a match.

The two long-lived adapters for this seam are deliberately scoped:

- Expenses uses `recognizeChinesePage` for invoice OCR while retaining its own invoice classification, railway-ticket rules, Poppler rendering, queue limits, and error mapping.
- ButterCheck uses `extractDocumentEvidence` to present document evidence before its own field comparisons.

```ts
const evidence = await extractDocumentEvidence({ data, mimeType: 'application/pdf', maxPages: 8 })
// evidence.pages[0] = { page, width, height, image: Buffer, text, regions }
// region = { text, x, y, width, height, confidence }

const identifier = await recognizeDocumentRegion(evidence.pages[0].image, {
  region: { x: 180, y: 24, width: 116, height: 36 },
  mode: 'numeric',
})
// candidates remain in original-PNG coordinates; the caller owns the rectangle
// and any decision to accept, correct, or compare a candidate.
```

Evidence extraction uses the package's existing bounded queue, per-PDF worker timeout, job timeout, and shared Chinese OCR worker. PDF rasters pass through Poppler in memory; user originals and generated evidence do not enter package storage. It does not mutate or replace the legacy `extractDocumentText` or `recognizeChinesePage` behavior.

`extractDocumentEvidence`, `extractDocumentText`, and `recognizeDocumentRegion` accept an optional `AbortSignal`. Cancellation terminates active PDF workers and resets active OCR workers before the queued job is released, returning `DocumentTextError` with code `cancelled`.

The package must not own application routes, authentication, authorization, storage, invoice rules, ButterCheck matching rules, contract rules, database access, AI recognition, or audit behavior. It does not infer, normalize into business identities, or decide a comparison from OCR text. Richer sends contract page images directly to Qwen and must not depend on this package as an OCR fallback. If both Expenses and ButterCheck adapters are removed, delete this package instead of preserving a zero-consumer shared seam.
