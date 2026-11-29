import {
  classifyChineseTranslation,
  extractUsableForms,
  flattenFreeDictionaryPayload
} from "../diagnostics/lexi-v07/freedictionary-adapter.js";

const DB_NAME = "lexi-personal-v08";
const DB_VERSION = 1;
const API_BASE = "https://freedictionaryapi.com/api/v1/entries/en/";
const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  db: null,
  words: [],
  categories: [],
  recent: [],
  activeView: "search",
  activePractice: "cards",
  currentWord: "",
  currentPayload: null,
  cardIndex: 0,
  cardRevealed: false,
  quiz: [],
  quizIndex: 0,
  quizAnswered: false,
  quizScore: 0,
  quizChoice: null
};

function normalizeWord(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function showToast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => element.classList.remove("show"), 2300);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("words")) db.createObjectStore("words", { keyPath: "key" });
      if (!db.objectStoreNames.contains("categories")) db.createObjectStore("categories", { keyPath: "id" });
      if (!db.objectStoreNames.contains("recent")) db.createObjectStore("recent", { keyPath: "key" });
      if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("無法開啟本機資料庫"));
  });
}

function idbRequest(storeName, mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = state.db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    let request;
    try { request = operation(store); }
    catch (error) { reject(error); return; }
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("資料庫操作失敗"));
  });
}

const idbGet = (store, key) => idbRequest(store, "readonly", objectStore => objectStore.get(key));
const idbGetAll = store => idbRequest(store, "readonly", objectStore => objectStore.getAll());
const idbPut = (store, value) => idbRequest(store, "readwrite", objectStore => objectStore.put(value));
const idbDelete = (store, key) => idbRequest(store, "readwrite", objectStore => objectStore.delete(key));
const idbClear = store => idbRequest(store, "readwrite", objectStore => objectStore.clear());

async function loadState() {
  [state.words, state.categories, state.recent] = await Promise.all([
    idbGetAll("words"), idbGetAll("categories"), idbGetAll("recent")
  ]);
  state.words.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  state.categories.sort((a, b) => a.name.localeCompare(b.name, "zh-Hant"));
  state.recent.sort((a, b) => b.at - a.at);
  renderLibrary();
  renderRecent();
  renderPractice();
}

function setConnectionStatus() {
  const element = $("#connectionStatus");
  const online = navigator.onLine;
  element.classList.toggle("online", online);
  element.classList.toggle("offline", !online);
  $("span", element).textContent = online ? "線上" : "離線";
}

function switchView(view) {
  state.activeView = view;
  $$(".view").forEach(section => section.classList.toggle("active", section.id === `view-${view}`));
  $$(".nav-button").forEach(button => button.classList.toggle("active", button.dataset.view === view));
  if (view === "library") renderLibrary();
  if (view === "practice") renderPractice();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function addRecent(word) {
  const key = normalizeWord(word);
  const record = { key, word, at: Date.now() };
  idbPut("recent", record).then(async () => {
    const all = await idbGetAll("recent");
    all.sort((a, b) => b.at - a.at);
    await Promise.all(all.slice(8).map(item => idbDelete("recent", item.key)));
    state.recent = all.slice(0, 8);
    renderRecent();
  }).catch(() => showToast("查詢紀錄無法儲存"));
}

function renderRecent() {
  const container = $("#recentList");
  if (!state.recent.length) {
    container.innerHTML = '<p class="muted small">尚無查詢紀錄。</p>';
    return;
  }
  container.innerHTML = state.recent.map(item =>
    `<button class="recent-chip" data-action="recent-search" data-word="${escapeHtml(item.word)}">${escapeHtml(item.word)}</button>`
  ).join("");
}

async function fetchPayload(word) {
  const cached = await idbGet("cache", word).catch(() => null);
  const isFresh = cached?.payload && Date.now() - cached.savedAt < CACHE_MAX_AGE;
  if (isFresh) return { payload: cached.payload, source: "cache" };

  if (!navigator.onLine) {
    if (cached?.payload) return { payload: cached.payload, source: "stale-cache" };
    throw new Error("目前離線，而且這個單字尚未有快取資料。");
  }

  try {
    const response = await fetch(`${API_BASE}${encodeURIComponent(word)}?translations=true`, {
      headers: { Accept: "application/json" }
    });
    if (!response.ok) throw new Error(`詞典服務回應 ${response.status}`);
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.entries)) throw new Error("詞典回傳的資料格式不正確。");
    await idbPut("cache", { key: word, payload, savedAt: Date.now() });
    return { payload, source: "network" };
  } catch (error) {
    if (cached?.payload) return { payload: cached.payload, source: "stale-cache", warning: error.message };
    throw error;
  }
}

function translationHtml(sense) {
  const translations = (sense.translations || []).map(classifyChineseTranslation).filter(Boolean);
  const groups = [
    ["普通話", translations.filter(item => item.languageFamily === "mandarin")],
    ["粵語", translations.filter(item => item.languageFamily === "cantonese")],
    ["中文（語言／字體未標明）", translations.filter(item => item.languageFamily === "chinese-unspecified")]
  ];
  return groups.filter(([, items]) => items.length).map(([label, items]) =>
    `<div class="translation-block"><span class="translation-label">${label}</span><span class="translation-text">${items.map(item => escapeHtml(item.word)).join("；")}</span></div>`
  ).join("");
}

function renderSense(sense, index, depth = 0) {
  const tags = (sense.tags || []).map(tag => `<span class="mini-tag">${escapeHtml(tag)}</span>`).join("");
  const examples = (sense.examples || []).slice(0, 3).map(example =>
    `<div class="example-block"><span class="example-label">EXAMPLE</span>${escapeHtml(example)}</div>`
  ).join("");
  const synonyms = (sense.synonyms || []).slice(0, 8);
  const synonymHtml = synonyms.length
    ? `<div class="translation-block"><span class="translation-label">近義詞</span><span class="translation-text">${synonyms.map(escapeHtml).join("、")}</span></div>` : "";
  const nested = (sense.subsenses || []).map((child, childIndex) => renderSense(child, `${index}.${childIndex}`, depth + 1)).join("");
  return `<article class="sense"><span class="sense-number">${escapeHtml(index)}${depth ? " 子義" : ""}</span><p class="definition">${escapeHtml(sense.definition || "（來源未提供英文定義）")}</p><div class="definition-tags">${tags}</div>${translationHtml(sense)}${examples}${synonymHtml}${nested ? `<div class="nested-senses">${nested}</div>` : ""}</article>`;
}
gs || []).join(" · "))}</small></span>`
  ).join("　");
  const forms = extractUsableForms(entry.forms).slice(0, 14);
  const formHtml = forms.length ? `<div class="entry-meta"><h3>詞形</h3><div class="meta-items">${forms.map(form => `<span class="meta-chip">${escapeHtml(form.word)}${form.tags?.length ? ` · ${escapeHtml(form.tags.join(", "))}` : ""}</span>`).join("")}</div></div>` : "";
  const senses = (entry.senses || []).map((sense, index) => renderSense(sense, index + 1)).join("");
  return `<section class="sense-group"><div class="pos-heading"><span class="pos-tag">${escapeHtml(entry.partOfSpeech || "詞性未標明")}</span><span class="sense-count">${(entry.senses || []).length} 個主要詞義</span></div>${ipaHtml ? `<div class="detail-sub">${ipaHtml}</div>` : ""}${senses || '<p class="muted small">來源沒有提供詞義。</p>'}${formHtml}</section>`;
}

function isSaved(word) {
  return state.words.some(item => item.key === normalizeWord(word));
}

function renderDetail(payload, word, source, warning = "") {
  state.currentWord = word;
  state.currentPayload = payload;
  const panel = $("#detailPanel");
  const englishEntries = (payload.entries || []).filter(entry => !entry.language?.code || entry.language.code === "en");
  if (!englishEntries.length) {
    panel.hidden = false;
    panel.innerHTML = `<div class="empty-state">找不到「${escapeHtml(word)}」的英文詞條。請確認拼字，或試試其他形式。</div>`;
    return;
  }
  const allIpa = englishEntries.flatMap(entry => entry.pronunciations || []).filter(item => item.type === "ipa");
  const saved = state.words.find(item => item.key === normalizeWord(word));
  const attribution = payload.source || {};
  const sourceUrl = attribution.url || `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`;
  const license = attribution.license || {};
  const sourceStatus = source === "cache" ? "本機快取" : source === "stale-cache" ? "離線／舊快取" : "線上資料";
  panel.hidden = false;
  panel.innerHTML = `
    <div class="detail-header"><div><h2 class="detail-word">${escapeHtml(word)}</h2><div class="detail-sub"><span class="detail-source">${sourceStatus}</span>${allIpa.length ? `<span class="ipa-chip">${allIpa.length} 組音標</span>` : ""}</div></div><button class="tiny-button" data-action="speak" data-word="${escapeHtml(word)}">▶ 發音</button></div>
    ${warning ? `<p class="search-message">${escapeHtml(warning)}；目前顯示先前快取資料。</p>` : ""}
    <div class="detail-actions"><button class="primary-button" data-action="toggle-save" data-word="${escapeHtml(word)}">${saved ? "已加入單字本" : "加入單字本"}</button><button class="secondary-button" data-action="go-library">查看單字本</button></div>
    <label class="eyebrow" for="wordNote">我的筆記／中文補充</label><textarea id="wordNote" class="note-editor" placeholder="可自行補充常用中文意思、搭配詞或例句。">${escapeHtml(saved?.note || "")}</textarea><div class="detail-actions"><button class="secondary-button" data-action="save-note" data-word="${escapeHtml(word)}">儲存筆記</button></div>
    ${englishEntries.map(renderEntry).join("")}
    <p class="attribution">資料來源：<a class="plain-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener">Wiktionary 原始詞條 ↗</a>${license.name ? ` · 授權：${escapeHtml(license.name)}${license.url ? `（<a class="plain-link" href="${escapeHtml(license.url)}" target="_blank" rel="noopener">授權說明</a>）` : ""}` : ""}。詞義與翻譯依來源提供情況而異。</p>
  `;
}

async function doSearch(rawWord) {
  const word = normalizeWord(rawWord);
  if (!word || !/^[a-z][a-z' -]*$/i.test(word)) {
    $("#searchMessage").textContent = "請輸入英文字母組成的單字或片語。";
    return;
  }
  $("#searchInput").value = word;
  $("#searchButton").disabled = true;
  $("#searchMessage").textContent = "正在查詢詞典資料⋯";
  $("#detailPanel").hidden = true;
  try {
    const result = await fetchPayload(word);
    const existing = state.words.find(item => item.key === word);
    if (existing && !existing.payload) {
      const updated = { ...existing, payload: result.payload, updatedAt: Date.now() };
      await idbPut("words", updated);
      state.words = state.words.map(item => item.key === word ? updated : item);
      renderLibrary();
    }
    renderDetail(result.payload, word, result.source, result.warning || "");
    $("#searchMessage").textContent = result.source === "stale-cache" ? "目前無法連線，顯示的是先前快取資料。" : "";
    addRecent(word);
  } catch (error) {
    $("#searchMessage").textContent = error.message || "查詢失敗，請稍後再試。";
    $("#detailPanel").hidden = false;
    $("#detailPanel").innerHTML = `<div class="empty-state">${escapeHtml(error.message || "查詢失敗")}</div>`;
  } finally {
    $("#searchButton").disabled = false;
  }
}

async function toggleSave(word) {
  const key = normalizeWord(word);
  const existing = state.words.find(item => item.key === key);
  if (existing) {
    await idbDelete("words", key);
    state.words = state.words.filter(item => item.key !== key);
    showToast("已從單字本移除");
  } else {
    const record = { key, word, payload: state.currentPayload, note: "", categories: [], level: "new", createdAt: Date.now(), updatedAt: Date.now() };
    await idbPut("words", record);
    state.words.unshift(record);
    showToast("已加入單字本");
  }
  renderDetail(state.currentPayload, word, "cache");
  renderLibrary();
  renderPractice();
}

async function saveNote(word) {
  const key = normalizeWord(word);
  let record = state.words.find(item => item.key === key);
  const note = $("#wordNote")?.value.trim() || "";
  if (!record) {
    record = { key, word, payload: state.currentPayload, note, categories: [], level: "new", createdAt: Date.now(), updatedAt: Date.now() };
    state.words.unshift(record);
  } else {
    record = { ...record, payload: state.currentPayload || record.payload, note, updatedAt: Date.now() };
    state.words = state.words.map(item => item.key === key ? record : item);
  }
  await idbPut("words", record);
  renderLibrary();
  renderPractice();
  showToast(note ? "筆記已儲存" : "已清除筆記");
}

function getMandarinGloss(record) {
  if (record.note?.trim()) return record.note.trim();
  if (!record.payload) return "";
  const senses = flattenFreeDictionaryPayload(record.payload);
  for (const sense of senses) {
    const gloss = sense.mandarinTranslations?.[0]?.word;
    if (gloss) return gloss;
  }
  return "";
}

function renderLibrary() {
  $("#libraryCount").textContent = `${state.words.length} 個單字`;
  const filter = $("#categoryFilter");
  const selected = filter.value || "all";
  filter.innerHTML = `<option value="all">全部分類</option>${state.categories.map(category => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join("")}`;
  filter.value = state.categories.some(item => item.id === selected) ? selected : "all";
  const words = state.words.filter(item => filter.value === "all" || (item.categories || []).includes(filter.value));
  const list = $("#libraryList");
  if (!words.length) {
    list.innerHTML = '<div class="empty-state">單字本目前是空的。查詢單字後，按下「加入單字本」即可收藏。</div>';
    return;
  }
  list.innerHTML = words.map(record => {
    const gloss = getMandarinGloss(record) || "尚未補充中文筆記";
    const categories = (record.categories || []).map(id => state.categories.find(category => category.id === id)?.name).filter(Boolean);
    return `<article class="word-row"><div class="word-row-main"><div class="word-row-title">${escapeHtml(record.word)}</div><div class="word-row-gloss">${escapeHtml(gloss)}</div><div class="word-row-meta">${categories.map(name => `<span class="mini-tag">${escapeHtml(name)}</span>`).join("")}<span class="mini-tag">${escapeHtml(record.level || "new")}</span></div><select class="select-control word-category-select" data-word-category="${escapeHtml(record.key)}" aria-label="設定 ${escapeHtml(record.word)} 的分類"><option value="">未分類</option>${state.categories.map(category => `<option value="${escapeHtml(category.id)}" ${(record.categories || []).includes(category.id) ? "selected" : ""}>${escapeHtml(category.name)}</option>`).join("")}</select></div><div class="word-row-actions"><button class="tiny-button" data-action="open-saved" data-word="${escapeHtml(record.