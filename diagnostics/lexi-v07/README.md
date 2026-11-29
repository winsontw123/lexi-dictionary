# Lexi data integration v0.7

This is a diagnostic/data-layer package, not yet the complete user-facing Lexi app.

## What changed from v0.6
- Recognizes the real FreeDictionaryAPI language codes `cmn` (Mandarin) and `yue` (Cantonese).
- Keeps Mandarin, Cantonese, and Chinese translations with unspecified language/script separate.
- Does not assume `cmn` means Traditional Chinese; raw translation text is preserved.
- Separates IPA pronunciations and filters obvious form-table placeholders such as `no-table-tags`, `glossary`, and `-`.
- Does not suggest matches for KOReader senses without English definitions.
- Similarity remains review-only; only one exact normalized English definition with matching part of speech may be auto-linked.

## Files
- `freedictionary-capture.js`: sequential browser capture with retries and payload validation.
- `freedictionary-adapter.js`: nested-sense adapter, language-aware Chinese translations, IPA, and filtered forms.
- `sense-matcher-v07.js`: conservative cross-source matcher.
- `test-v07.mjs`: regression tests using mock responses.
- `analyze-live-capture.mjs`: local audit command for a capture JSON and KOReader sense sample.
- `LIVE_CAPTURE_AUDIT.md`: aggregate findings from the real iPhone Safari capture on 2026-11-29.

## Run tests

```bash
node --experimental-default-type=module test-v07.mjs
```

To reproduce the live comparison locally, pass the exported capture JSON and KOReader sense sample to `analyze-live-capture.mjs`. The captured user payload is not committed to this public repository; only aggregate results are published here.

## Source and licensing

The API payloads identify Wiktionary as the source and CC BY-SA 4.0 as the license. Preserve source URLs and license metadata with imported records. Redistribution of derived dictionary data must follow the source license terms.
