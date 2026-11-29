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
  $$(".nav-button").forEach(button => button.classList.toggle("active", button.dataset.view === view))