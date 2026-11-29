# Lexi integration preparation v0.6

Not a deployed app. Prepares live cross-provider audit.

- `freedictionary-capture.js`: sequential capture of 20 real API payloads, retries and progress callback.
- `freedictionary-adapter.js`: flatten entries and nested subsenses, retain Chinese translations and raw senses.
- `sense-matcher-v06.js`: exact-only auto-link policy; weighted lexical similarity only ranks candidates.
- `ko-20-word-senses.json`: extracted KOReader sample (retained in the local audit package; not committed in this diagnostic deployment).
- `test-v06.mjs`: mock-fetch and adapter/matcher tests.
- `INTEGRATION_AUDIT.md`: verified facts and remaining dependency.

Run: `node --experimental-default-type=module test-v06.mjs`

Live API capture has not been claimed as tested until run in an HTTPS browser.

`capture.html` is a temporary diagnostics page intended to be hosted alongside the capture module on the HTTPS test site. It is not part of the user-facing Lexi UI.
