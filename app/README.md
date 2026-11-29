# Lexi v0.8 personal PWA

Lexi is a static, iPhone-first English vocabulary workspace hosted under `/app/` on GitHub Pages. The existing root diagnostic page is intentionally preserved.

## Features in this first app slice

- Search English words and phrases through FreeDictionaryAPI.
- Show part of speech, nested senses, IPA variants and dialect tags, usable inflection forms, examples, and available translations.
- Keep Mandarin (`cmn`), Cantonese (`yue`), and unspecified Chinese records visibly separate. The app does not infer Traditional Chinese from the Mandarin language code.
- Save words, personal notes, categories and recent searches in IndexedDB.
- Flashcards and multiple-choice practice based on saved items with available Chinese prompts.
- JSON export/import for personal backup.
- Browser speech synthesis fallback, explicitly identified as system speech rather than a dictionary recording.
- Service-worker cache for the app shell and dictionary adapter. New lookups still need an internet connection; saved data and cached lookups remain local to the device.

## Run checks

```sh
node --check app/app.js
node --check app/sw.js
node app/test-app-contract.mjs
node --experimental-default-type=module diagnostics/lexi-v07/test-v07.mjs
```

## Data source and licensing

FreeDictionaryAPI provides the structured English entries and identifies Wiktionary as the source. Retain each returned source URL and license metadata with saved entries. Wiktionary-derived content is marked CC BY-SA 4.0; redistribution of adapted data must follow the license terms. API translation coverage is incomplete, so user notes and the separately maintained KOReader en-zh source remain important parts of the wider Lexi data plan.

## Current scope

This is an early usable app slice, not the completed dictionary corpus. The KOReader dictionary is not yet bundled into the public app. Speech is device/browser-generated. App behaviour still needs confirmation on a real iPhone Safari installation, including IndexedDB persistence after force-close/reopen and offline launch.
