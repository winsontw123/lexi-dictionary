# Lexi v0.9 personal PWA

Lexi is a static, iPhone-first English vocabulary workspace hosted under `/app/` on GitHub Pages. The existing root diagnostic page is intentionally preserved.

## Features in this first app slice

- Search English words and phrases through FreeDictionaryAPI.
- Show part of speech, nested senses, IPA variants and dialect tags, usable inflection forms, examples, and available translations.
- Keep Mandarin (`cmn`), Cantonese (`yue`), and unspecified Chinese records visibly separate. The app does not infer Traditional Chinese from the Mandarin language code.
- Save words, personal notes, categories and recent searches in IndexedDB.
- Flashcards and multiple-choice practice based on saved items with available Chinese prompts.
- JSON export/import for personal backup.
- Browser speech synthesis fallback, explicitly identified as system speech rather than a dictionary recording.
- Service-worker cache for the app shell, dictionary adapter and local dictionary importer.
- Import the original KOReader `en-zh.zip` from Settings. Lexi validates the ZIP/StarDict index structure, stores the dictionary body as a Blob in IndexedDB, and creates indexed headword/alias tables in batches. It does not convert the full dictionary to a huge JSON file.
- Search KOReader headwords and aliases locally; if the API is unavailable, the installed local bilingual dictionary can still return its entry.
- Local dictionary storage is device-specific. Allow around 100 MB free space. The imported dictionary is not uploaded to a server.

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

This is an early usable app slice, not the completed dictionary corpus. The KOReader dictionary is not bundled in the public repository; each device imports its own local copy. Speech is device/browser-generated. App behaviour still needs confirmation on a real iPhone Safari installation, including large-file import, IndexedDB persistence after force-close/reopen, and offline launch.


## KOReader import format

The importer supports the source archive's standard ZIP entries and nested GZIP dictionary body. It validates the `.ifo` word counts, every `.idx` byte range, and every `.syn` target before installing. ZIP64, encrypted and multi-disk archives are not supported. Only the source's `+的` and `+地` markers are normalized for display; raw data is preserved and other plus markers remain visible. Keep the supplied ATTRIBUTION and LICENSE notices with redistributed copies.
