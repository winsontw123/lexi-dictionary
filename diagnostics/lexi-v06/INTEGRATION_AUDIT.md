# Lexi v0.6 integration preparation

## Verified
- v0.5 regression tests pass.
- Uploaded KOReader archive sample: 20 words, 152 numbered senses, 125 with Chinese translation and 125 with English definition.
- FreeDictionaryAPI official schema includes nested `subsenses`, per-sense translations, source URL and license.
- Official API documentation states 1,000 requests/hour/IP and Wiktionary CC BY-SA 4.0 attribution requirements.

## Live cross-provider test limitation
The current execution environment cannot resolve external DNS, and the web fetcher cannot retrieve the JSON endpoint. Earlier iPhone Safari diagnostics confirmed CORS and HTTP 200 for several words, but did not save response payloads. No live response is fabricated.

## Next live verification
Once deployed over HTTPS, run `freedictionary-capture.js` in the already-tested Safari browser and export the 20 payloads. This should be integrated into a temporary developer diagnostics route, not require the user to run scripts manually.

## Matching policy
Only normalized exact English definition + same POS can be auto-linked. Weighted lexical similarity ranks candidates but never merges. Chinese gloss similarity is not used as alignment evidence.

## Additional source research: Chinese `+` marker

The upstream dictionary's public page identifies the sources and construction layers:
- WordNet provides concepts, sense structure, English definitions and examples.
- Open Multilingual Wordnet supplies Chinese words attached to those concepts.
- Wiktionary is layered on top for slang, idioms, proper nouns, pronunciation and inflection tables.

A live Chinese Open WordNet browser exposes lemmas such as `最重要+的`, `重要+的`, `有影响力+的`, `塞爾維亞+語` and `補充生殖+型` with the plus sign intact. This supports interpreting `+` as a source lexical segmentation / morpheme-boundary marker rather than a literal plus operator. However, the public documentation found so far does not provide a formal specification for every possible `+` pattern. Therefore the application may offer a normalized display candidate for known suffix boundaries while preserving raw text; it must not delete arbitrary plus signs.

## Important architecture conclusion

KOReader's WordNet portion has synset identity behind its English/Chinese pairing. That is stronger alignment evidence than string similarity and should be preserved if the source build data exposes the synset identifier. The current distributed StarDict article does not expose the synset ID in the parsed display text, so cross-linking it to FreeDictionaryAPI still relies on English definitions unless the build's source manifest can be incorporated.
