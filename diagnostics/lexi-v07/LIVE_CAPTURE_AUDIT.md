# Lexi live API audit — 20-word capture

**Captured:** 2026-11-29 13:50 UTC  
**Provider:** FreeDictionaryAPI  
**Endpoint:** `https://freedictionaryapi.com/api/v1/entries/en/{word}?translations=true`  
**Capture:** User's iPhone Safari, exported JSON from the diagnostic page.

## Request success

| Metric | Result |
|---|---:|
| Requested words | 20 |
| Captured responses | 20 |
| HTTP 200 + valid JSON | 20 / 20 |
| API errors / invalid JSON | 0 |

This verifies the real browser request path for this sample, not universal uptime or full dictionary coverage.

## Payload coverage

| Data | Count |
|---|---:|
| English entries | 37 |
| Sense records (including nested subsenses) | 284 |
| Example sentences | 178 |
| IPA pronunciation records | 155 |
| Raw inflection/form records | 212 |
| Usable form candidates after excluding 15 placeholders | 197 |
| Mandarin translation records (`cmn`) | 67 |
| Cantonese translation records (`yue`) | 12 |

17 of the 20 requested headwords had at least one Mandarin translation record. `abandon`, `significant`, and `particular` had no Chinese translation records in this response. Translation records are sparse at the individual-sense level; they do not translate every English sense.

The 79 Chinese translation records include 42 strings containing `/`, commonly paired Traditional/Simplified-looking forms (for example, `來臨 /来临`). The API's `cmn` language label identifies Mandarin, not a guaranteed Traditional Chinese script. Preserve the raw text; do not treat the first half as a formally guaranteed Traditional Chinese conversion.

## KOReader comparison

The KOReader sample contains 152 senses across the same 20 words:

| KOReader sample | Count |
|---|---:|
| Senses | 152 |
| Senses with English definitions | 125 |
| Senses without English definitions | 27 |
| Senses with Chinese glosses | 125 |
| Senses with both English definition and Chinese gloss | 125 |

Using the conservative matcher (same normalized English definition + same part of speech):

| Match result | Count |
|---|---:|
| Exact links | 15 |
| Similarity-only review candidates with shared definition terms | 96 |
| No shared terms to rank | 14 |
| No English definition in KOReader source | 27 |
| Duplicate exact targets | 0 |

Only 15 / 125 (12%) of KOReader senses that have English definitions obtained an exact automatic cross-source link in this sample. Similarity suggestions are not proof of sense identity and must not be merged automatically.

## Data quality and integration decisions

1. **Keep KOReader Chinese glosses as an independent source.** FreeDictionaryAPI's Mandarin translations are useful supplements, but too sparse to replace the existing Chinese dictionary content.
2. **Keep Cantonese separate.** `yue` must not silently appear as Mandarin vocabulary data.
3. **Do not infer Traditional Chinese from `cmn`.** Preserve raw text and source language code. A later display-normalization layer needs an explicit conversion source/library or manually verified mappings.
4. **Preserve provenance per record.** Keep API source URL and license metadata with imported senses.
5. **Do not display every form blindly.** Of 212 raw form records, 15 are metadata/template placeholders or empty values (for example, `no-table-tags`, `glossary`, and `-`). The adapter filters these, leaving 197 form candidates, some of which may still be rare or archaic.
6. **Keep sense alignment conservative.** Exact definition + POS is the only automatic link; candidates go to human review.
7. **Treat breadth as nonrepresentative.** These 20 words were selected as a validation sample, not a statistically representative coverage test for all Lexi vocabulary.

## Conclusion

The real API integration works in Safari and provides useful English lexical data, examples, IPA, and limited per-sense Mandarin translations. The best architecture is a **multi-source dictionary**: FreeDictionaryAPI for structured English lexical data, KOReader for the broader English–Chinese gloss base, and a conservative crosswalk joining only high-confidence exact sense matches. The current evidence does not justify replacing KOReader's translation layer with FreeDictionaryAPI.
