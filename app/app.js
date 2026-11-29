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
