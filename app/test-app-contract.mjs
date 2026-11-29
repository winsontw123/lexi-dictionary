import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const root = path.dirname(new URL(import.meta.url).pathname);
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
const queriedIds = new Set([...js.matchAll(/\$\("#([A-Za-z0-9_-]+)"/g)].map(match => match[1]));
const dynamicallyCreated = new Set(['wordNote']);
const missing = [...queriedIds].filter(id => !ids.has(id) && !dynamicallyCreated.has(id));
assert.deepEqual(missing, [], `App JS references missing HTML IDs: ${missing.join(', ')}`);
assert.ok(js.includes('function renderEntry(entry)'), 'Dictionary entry renderer must be present');
assert.ok(!/(^|\\n)ePractice !== "quiz";/.test(js), 'Stray partial practice renderer fragment must not return');
assert.ok(!js.includes('gs || []).join(" · "))'), 'Stray partial IPA renderer fragment must not return');
assert.ok(js.includes('event.preventDefault()'), 'Search form must prevent native page reload');
assert.ok(js.includes('data-view'), 'Bottom navigation event delegation must be present');
assert.ok(js.includes('themeToggle'), 'Theme toggle handler must be present');
assert.ok(html.includes('id="appDrawer"'), 'Lexi 0.6 drawer navigation must be present');
assert.ok(html.includes('id="quickLookupOpen"'), 'Floating quick lookup must be present');
assert.ok(html.includes('id="view-quiz"'), 'Quiz must have a dedicated view');
assert.ok(html.includes('id="cardCategory"'), 'Flashcards must support category range selection');
assert.ok(js.includes('highlightHeadword'), 'Queried headword must be highlighted in examples');
assert.ok(css.includes('.drawer.open'), 'Drawer interaction styles must be present');
for (const required of ['searchForm','searchInput','detailPanel','libraryList','flashcardArea','quizArea','importFile','toast','koreaderImport','koreaderZip','koreaderStatus','koreaderProgress','koreaderProgressBar','koreaderAttribution','koreaderZip','koreaderImport','koreaderStatus','koreaderProgress','koreaderProgressBar','koreaderAttribution']) {
  assert.ok(ids.has(required), `Missing required app element: ${required}`);
}
for (const feature of ['indexedDB.open','createObjectStore("words"','createObjectStore("cache"','SpeechSynthesisUtterance','lexi-backup-v1','serviceWorker.register','readKoReaderArchive','parseStarDictIndexBatches','koreaderEntries','koreaderAliases']) {
  assert.ok(js.includes(feature), `Missing app feature marker: ${feature}`);
}
assert.equal(manifest.scope, './');
assert.equal(manifest.start_url, './');
assert.equal(manifest.display, 'standalone');
assert.ok(sw.includes('freedictionaryapi.com') === false, 'API data must remain network-only and must not be cached by the service worker');
assert.ok(css.includes('.bottom-nav'));
assert.ok(js.includes('readKoReaderArchive'));
assert.ok(sw.includes('koreader-importer.js'));
assert.ok(html.includes('id=\"koreaderSettings\"'));
assert.ok(css.includes('.koreader-supplement'));
assert.ok(sw.includes('./koreader-importer.js'), 'Offline shell must cache the KOReader importer module');
console.log(`PASS: ${queriedIds.size} DOM selectors resolve; IndexedDB, backup, speech, dictionary import, manifest and offline-shell contracts present.`);
