import {
  classifyChineseTranslation,
  extractUsableForms,
  flattenFreeDictionaryPayload
} from "../diagnostics/lexi-v07/freedictionary-adapter.js";
import { readKoReaderArchive, parseStarDictIndexBatches, parseStarDictSynonymBatches, renderKoReaderHtml } from "./koreader-importer.js";
import { callLexiAI, getAIConfig, saveAIConfig, testLexiAI } from "./ai-client.js";

const DB_NAME = "lexi-personal-v08";
const DB_VERSION = 3;
const API_BASE = "https://freedictionaryapi.com/api/v1/entries/en/";
const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  db: null,
  words: [],
  categories: [],
  collections: [],
  activeCollectionId: "",
  selectionMode: false,
  recent: [],
  activeView: "search",
  activePractice: "cards",
  quizDirection: "en-zh",
  currentWord: "",
  currentPayload: null,
  currentKoReaderGloss: "",
  currentMachineGloss: "",
  koreaderReady: false,
  koreaderMeta: null,
  cardIndex: 0,
  cardRevealed: false,
  quiz: [],
  quizIndex: 0,
  quizAnswered: false,
  quizScore: 0,
  quizChoice: null,
  selectedWords: new Set(),
  viewHistory: [],
  aiConversation: [],
  aiContext: "",
  aiCloze: null,
  aiClozeAnswers: {},
  currentAITranslation: null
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
      if (!db.objectStoreNames.contains("collections")) db.createObjectStore("collections", { keyPath: "id" });
      if (!db.objectStoreNames.contains("recent")) db.createObjectStore("recent", { keyPath: "key" });
      if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache", { keyPath: "key" });
      if (!db.objectStoreNames.contains("koreaderEntries")) { const entries=db.createObjectStore("koreaderEntries",{keyPath:"entryIndex"}); entries.createIndex("wordKey","wordKey",{unique:false}); }
      if (!db.objectStoreNames.contains("koreaderAliases")) { const aliases=db.createObjectStore("koreaderAliases",{keyPath:"aliasRow"}); aliases.createIndex("wordKey","wordKey",{unique:false}); }
      if (!db.objectStoreNames.contains("koreaderMeta")) db.createObjectStore("koreaderMeta",{keyPath:"key"});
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

async function loadState(){
  [state.words,state.categories,state.recent,state.collections]=await Promise.all([idbGetAll("words"),idbGetAll("categories"),idbGetAll("recent"),idbGetAll("collections")]);
  if(!state.collections.length){const legacy={id:"collection-default",name:"我的單字本",createdAt:Date.now()};await idbPut("collections",legacy);state.collections=[legacy];}
  state.collections.sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
  state.activeCollectionId=state.collections.some(c=>c.id===state.activeCollectionId)?state.activeCollectionId:state.collections[0].id;
  let migrated=false;
  state.categories=state.categories.map(c=>{if(!c.collectionId){migrated=true;return {...c,collectionId:state.activeCollectionId};}return c;});
  state.words=state.words.map(w=>{if(!Array.isArray(w.collectionIds)||!w.collectionIds.length){migrated=true;return {...w,collectionIds:[state.activeCollectionId]};}return w;});
  if(migrated)await Promise.all([...state.categories.map(x=>idbPut("categories",x)),...state.words.map(x=>idbPut("words",x))]);
  state.words.sort((a,b)=>(b.updatedAt||b.createdAt||0)-(a.updatedAt||a.createdAt||0));state.categories.sort((a,b)=>a.name.localeCompare(b.name,"zh-Hant"));state.recent.sort((a,b)=>b.at-a.at);
  await refreshKoReaderStatus();if(state.koreaderReady)await enrichMissingLocalGlosses();
  renderCollectionSelectors();renderLibrary();renderRecent();renderPractice();updateQuizPoolInfo();
}

function setConnectionStatus() {
  const element = $("#connectionStatus");
  const online = navigator.onLine;
  element.classList.toggle("online", online);
  element.classList.toggle("offline", !online);
  $("span", element).textContent = online ? "線上" : "離線";
}

function switchView(view, options = {}) {
  const { push = true } = options;
  if (push && state.activeView !== view) state.viewHistory.push(state.activeView);
  state.activeView = view;
  document.querySelectorAll(".view").forEach(section => section.classList.toggle("active", section.id === `view-${view}`));
  const activeNavView = view === "word-detail" ? "search" : view.startsWith("quiz") ? "quiz" : view;
  document.querySelectorAll("[data-view]").forEach(button => button.classList.toggle("active", button.dataset.view === activeNavView));
  $("#navBack").hidden = view === "search";
  if (view === "library") renderLibrary();
  if (view === "practice") renderPractice();
  if (view === "quiz") updateQuizPoolInfo();
  if (view === "ai") renderAIConversation();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function goBack() {
  const previous = state.viewHistory.pop() || (state.activeView === "quiz-run" ? "quiz" : "search");
  switchView(previous, { push: false });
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


function updateKoReaderProgress(percent,message){const w=$("#koreaderProgress"),b=$("#koreaderProgressBar"),l=$("#koreaderStatus");if(w)w.hidden=false;if(b)b.value=percent;if(l)l.textContent=message}
function idbBulkPut(name,rows){return new Promise((resolve,reject)=>{const tx=state.db.transaction(name,"readwrite"),store=tx.objectStore(name);try{for(const row of rows)store.put(row)}catch(e){tx.abort();reject(e);return}tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error||new Error("本機資料寫入失敗"));tx.onabort=()=>reject(tx.error||new Error("本機資料寫入中斷"))})}
function idbGetAllByIndex(name,index,key){return idbRequest(name,"readonly",store=>store.index(index).getAll(IDBKeyRange.only(key)))}
async function refreshKoReaderStatus(){const record=await idbGet("koreaderMeta","ready").catch(()=>null);state.koreaderMeta=record||null;state.koreaderReady=!!record?.ready&&!!record?.dictionaryBlob;const s=$("#koreaderStatus"),a=$("#koreaderAttribution");if(s)s.textContent=state.koreaderReady?"已安裝："+Number(record.info?.wordcount||0).toLocaleString()+" 個主詞條、"+Number(record.info?.synwordcount||0).toLocaleString()+" 個別名。資料保存在此裝置。":"尚未安裝英漢詞庫。匯入原始 en-zh.zip 後，即可在單字查詢結果中加入中文補充。";if(a)a.textContent=state.koreaderReady?(record.attribution||"")+"\n\n"+(record.license||""):"來源：KOReader dictionaries en-zh；匯入後會保留 ATTRIBUTION 與 LICENSE。"}
async function importKoReaderDictionary(file){
 if(!file)return;if(state.koreaderReady&&!window.confirm("目前已安裝 KOReader 詞庫。重新匯入會取代本機舊詞庫，是否繼續？")){$("#koreaderZip").value="";return}
 const button=$("#koreaderImport");let replacing=false;button.disabled=true;updateKoReaderProgress(2,"開始讀取字典壓縮檔…");
 try{if(navigator.storage?.persist)await navigator.storage.persist().catch(()=>false);const archive=await readKoReaderArchive(file,p=>updateKoReaderProgress(p.percent,p.message));const estimate=await navigator.storage?.estimate?.().catch(()=>null);const need=archive.dictionaryBlob.size+archive.indexBuffer.byteLength+archive.synBuffer.byteLength+24*1024*1024;if(estimate?.quota&&estimate.quota-estimate.usage<need)throw Error("本機可用空間不足，預估至少需要 "+Math.ceil(need/1048576)+" MB。");
 updateKoReaderProgress(40,"正在建立本機詞條索引…");await Promise.all([idbClear("koreaderEntries"),idbClear("koreaderAliases"),idbDelete("koreaderMeta","ready")]);replacing=true;
 let n=0,total=archive.indexStats.count;for(const batch of parseStarDictIndexBatches(archive.indexBuffer,1000)){await idbBulkPut("koreaderEntries",batch);n+=batch.length;updateKoReaderProgress(40+Math.round(n/total*24),"建立主詞條索引 "+n.toLocaleString()+" / "+total.toLocaleString()+"…");await new Promise(r=>setTimeout(r,0))}
 n=0;total=archive.synonymStats.count;for(const batch of parseStarDictSynonymBatches(archive.synBuffer,2000)){await idbBulkPut("koreaderAliases",batch);n+=batch.length;updateKoReaderProgress(64+Math.round(n/total*27),"建立別名索引 "+n.toLocaleString()+" / "+total.toLocaleString()+"…");await new Promise(r=>setTimeout(r,0))}
 const metadata={key:"ready",ready:true,info:archive.info,dictionaryBlob:archive.dictionaryBlob,attribution:archive.attribution,license:archive.license,readme:archive.readme,importedAt:new Date().toISOString(),indexCount:archive.indexStats.count,aliasCount:archive.synonymStats.count};await idbPut("koreaderMeta",metadata);state.koreaderMeta=metadata;state.koreaderReady=true;updateKoReaderProgress(100,"匯入完成。英漢詞庫已保存在此裝置。");await refreshKoReaderStatus();showToast("KOReader 英漢詞庫安裝完成");if(state.currentWord)await attachKoReaderSupplement(state.currentWord)
 }catch(error){if(replacing)await Promise.all([idbClear("koreaderEntries").catch(()=>{}),idbClear("koreaderAliases").catch(()=>{}),idbDelete("koreaderMeta","ready").catch(()=>{})]);updateKoReaderProgress(0,error.message||"詞庫匯入失敗，請確認原始 en-zh.zip。");await refreshKoReaderStatus();showToast("詞庫匯入失敗")}
 finally{button.disabled=false;$("#koreaderZip").value=""}
}
async function enrichMissingLocalGlosses(){
  const missing=state.words.filter(record=>!record.note?.trim()&&!record.koreaderGloss?.trim()&&!getMandarinGloss(record));
  for(const record of missing){
    try{
      const entries=await lookupKoReaderEntries(record.word);
      if(!entries.length)continue;
      const gloss=renderKoReaderHtml(entries[0].rawHtml).boldGlosses.find(item=>item.display.trim())?.display.trim();
      if(!gloss)continue;
      const updated={...record,koreaderGloss:gloss,koreaderGlossSource:"koreader-en-zh",updatedAt:Date.now()};
      await idbPut("words",updated);
      state.words=state.words.map(item=>item.key===updated.key?updated:item);
    }catch(error){console.warn("Local Chinese lookup skipped:",record.word,error)}
  }
}
async function lookupKoReaderEntries(word){if(!state.koreaderReady||!state.koreaderMeta?.dictionaryBlob)return [];const key=normalizeWord(word);let rows=await idbGetAllByIndex("koreaderEntries","wordKey",key),alias=false;if(!rows.length){const found=await idbGetAllByIndex("koreaderAliases","wordKey",key),ids=[...new Set(found.map(x=>x.targetIndex))];rows=(await Promise.all(ids.map(id=>idbGet("koreaderEntries",id)))).filter(Boolean);alias=true}const unique=new Map(rows.map(x=>[x.entryIndex,x])),blob=state.koreaderMeta.dictionaryBlob,out=[];for(const row of [...unique.values()].slice(0,12))out.push({...row,rawHtml:await blob.slice(row.offset,row.offset+row.size).text(),isAlias:alias});return out}
async function attachKoReaderSupplement(word){const panel=$("#detailPanel");if(!panel||panel.hidden||!state.koreaderReady)return;panel.querySelector(".koreader-supplement")?.remove();const saved=state.words.find(x=>x.key===normalizeWord(word));state.currentKoReaderGloss=saved?.koreaderGloss||"";const entries=await lookupKoReaderEntries(word);if(!entries.length)return;const html=entries.map((entry,i)=>{const r=renderKoReaderHtml(entry.rawHtml),label=entry.isAlias?"別名對應："+entry.word:entry.word,warn=r.unresolvedPlusCount?'<p class="koreader-mark-warning">來源仍有 '+r.unresolvedPlusCount+' 處未確認的 + 標記，已保留原樣。</p>':"";return '<article class="koreader-entry"><div class="koreader-entry-title">'+escapeHtml(label)+(entries.length>1?" · "+(i+1):"")+'</div><div class="koreader-content">'+r.html+'</div>'+warn+'</article>'}).join("");const glosses=[...new Set(entries.flatMap(entry=>renderKoReaderHtml(entry.rawHtml).boldGlosses.map(x=>x.display.trim()).filter(Boolean)))],gloss=glosses.join("；");state.currentKoReaderGloss=gloss||state.currentKoReaderGloss;if(saved&&gloss&&!saved.note?.trim()&&saved.koreaderGloss!==gloss){const updated={...saved,koreaderGloss:gloss,koreaderGlossSource:"koreader-en-zh",updatedAt:Date.now()};await idbPut("words",updated);state.words=state.words.map(x=>x.key===updated.key?updated:x);renderLibrary()}const credit='<p class="koreader-attribution">來源：<a href="https://github.com/koreader-dicts" target="_blank" rel="noopener">koreader-dicts en-zh</a> · CC BY-SA 4.0。部分詞條混合繁體／簡體，Lexi 保留原文。僅對 +的、+地 作可逆的顯示正規化。</p>';const section=document.createElement("section");section.className="koreader-supplement";section.innerHTML='<div class="koreader-heading"><div><p class="eyebrow">SECONDARY BILINGUAL SOURCE</p><h3>中英詞典補充</h3></div><span class="koreader-badge">本機資料</span></div>'+html+credit;const source=panel.querySelector(".attribution");if(source)source.before(section);else panel.append(section)}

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
    if (!response.ok) throw new Error(`字典服務回應 ${response.status}`);
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.entries)) throw new Error("字典回傳的資料格式不正確。");
    await idbPut("cache", { key: word, payload, savedAt: Date.now() }).catch(error => console.warn("Cache write skipped:", error));
    return { payload, source: "network" };
  } catch (error) {
    if (cached?.payload) return { payload: cached.payload, source: "stale-cache", warning: error.message };
    throw error;
  }
}

function translationHtml(sense) {
  const translations = (sense.translations || []).map(classifyChineseTranslation).filter(Boolean);
  const groups = [
    ["國語（Mandarin）", translations.filter(item => item.languageFamily === "mandarin")],
    ["粵語", translations.filter(item => item.languageFamily === "cantonese")],
    ["中文（語言／字體未標明）", translations.filter(item => item.languageFamily === "chinese-unspecified")]
  ];
  return groups.filter(([, items]) => items.length).map(([label, items]) =>
    `<div class="translation-block"><span class="translation-label">${label}</span><span class="translation-text">${items.map(item => escapeHtml(item.word)).join("；")}</span></div>`
  ).join("");
}

function highlightHeadword(example) {
  const escaped = escapeHtml(example);
  const word = String(state.currentWord || "");
  if (!word) return escaped;
  return escaped.replace(new RegExp(`(^|[^A-Za-z])(${word})(?=$|[^A-Za-z])`, "gi"), '$1<mark class="example-word">$2</mark>');
}

function renderSense(sense, index, depth = 0) {
  const tags = (sense.tags || []).map(tag => `<span class="mini-tag">${escapeHtml(tag)}</span>`).join("");
  const examples = (sense.examples || []).slice(0, 3).map(example =>
    `<div class="example-block"><span class="example-label">EXAMPLE</span>${highlightHeadword(example)}</div>`
  ).join("");
  const synonyms = (sense.synonyms || []).slice(0, 8);
  const synonymHtml = synonyms.length
    ? `<div class="translation-block"><span class="translation-label">同義詞</span><span class="translation-text">${synonyms.map(escapeHtml).join("、")}</span></div>` : "";
  const nested = (sense.subsenses || []).map((child, childIndex) => renderSense(child, `${index}.${childIndex}`, depth + 1)).join("");
  return `<article class="sense"><span class="sense-number">${escapeHtml(index)}${depth ? " 次要詞義" : ""}</span><p class="definition">${escapeHtml(sense.definition || "（來源未提供英文定義）")}</p><div class="definition-tags">${tags}</div>${translationHtml(sense)}${examples}${synonymHtml}${nested ? `<div class="nested-senses">${nested}</div>` : ""}</article>`;
}

function renderEntry(entry) {
  const ipaHtml = (entry.pronunciations || [])
    .filter(item => item.type === "ipa" && item.value)
    .map(item => `<span class="ipa-chip">/${escapeHtml(item.value)}/${item.regions?.length ? ` <small>${escapeHtml(item.regions.join(" · "))}</small>` : ""}</span>`)
    .join("　");
  const forms = extractUsableForms(entry.forms).slice(0, 14);
  const formHtml = forms.length ? `<div class="entry-meta"><h3>詞形</h3><div class="meta-items">${forms.map(form => `<span class="meta-chip">${escapeHtml(form.word)}${form.tags?.length ? ` · ${escapeHtml(form.tags.join(", "))}` : ""}</span>`).join("")}</div></div>` : "";
  const senses = (entry.senses || []).map((sense, index) => renderSense(sense, index + 1)).join("");
  return `<section class="sense-group"><div class="pos-heading"><span class="pos-tag">${escapeHtml(entry.partOfSpeech || "詞性未標明")}</span><span class="sense-count">${(entry.senses || []).length} 個主要詞義</span></div>${senses || '<p class="muted small">來源沒有提供詞義。</p>'}${formHtml}</section>`;
}

function isSaved(word) {
  return state.words.some(item => item.key === normalizeWord(word) && (item.collectionIds||[]).includes(state.activeCollectionId));
}

function renderDetail(payload, word, source, warning = "") {
  state.currentWord = word;
  state.currentPayload = payload;
  const panel = $("#detailPanel");
  const englishEntries = (payload.entries || []).filter(entry => !entry.language?.code || entry.language.code === "en");
  const allIpa = englishEntries.flatMap(entry => entry.pronunciations || []).filter(item => item.type === "ipa" && item.value);
  const saved = state.words.find(item => item.key === normalizeWord(word));
  const attribution = payload.source || {};
  const sourceUrl = attribution.url || `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`;
  const license = attribution.license || {};
  const sourceStatus = source === "cache" ? "本機快取" : source === "stale-cache" ? "離線／舊快取" : source === "local" ? "本機英漢詞庫" : "線上資料";
  const senses = englishEntries.flatMap(entry => (entry.senses || []).map(sense => ({sense, pos:entry.partOfSpeech || "詞性未標明"})));
  const quick = senses.slice(0, 2).map(({sense,pos},i) => {
    const gloss = [...new Set((sense.translations || []).map(classifyChineseTranslation).filter(Boolean).map(x=>x.word))].join("；");
    return `<article class="quick-sense"><div class="quick-sense-meta"><span class="pos-tag">${escapeHtml(pos)}</span><span class="sense-number">詞義 ${i+1}</span></div><p class="quick-definition">${escapeHtml(sense.definition || "來源未提供英文定義")}</p>${gloss ? `<p class="quick-gloss">${escapeHtml(gloss)}</p>` : ""}</article>`;
  }).join("");
  const advanced = englishEntries.map(renderEntry).join("");
  const forms = englishEntries.flatMap(entry=>extractUsableForms(entry.forms)).slice(0,16);
  const formsHtml = forms.length ? `<div class="entry-meta"><h3>詞形變化</h3><div class="meta-items">${forms.map(form=>`<span class="meta-chip">${escapeHtml(form.word)}${form.tags?.length?` · ${escapeHtml(form.tags.join(", "))}`:""}</span>`).join("")}</div></div>` : "";
  panel.hidden = false;
  panel.innerHTML = `
    <header class="detail-header">
      <div class="detail-title-group"><h1 class="detail-word">${escapeHtml(word)}</h1>
        <div class="detail-sub ipa-line">${allIpa.length ? allIpa.slice(0,4).map(item=>`<span class="ipa-chip">/${escapeHtml(item.value)}/${item.regions?.length?` <small>${escapeHtml(item.regions.join(" · "))}</small>`:""}</span>`).join("") : '<span class="ipa-missing">來源未提供音標</span>'}</div>
        <span class="detail-source">${sourceStatus}</span>
      </div>
      <button class="pronunciation-button" data-action="speak" data-word="${escapeHtml(word)}" aria-label="播放發音">▶</button>
    </header>
    ${warning ? `<p class="search-message">${escapeHtml(warning)}；目前顯示先前快取資料。</p>` : ""}
    <div class="detail-actions primary-detail-actions"><button class="primary-button" data-action="toggle-save" data-word="${escapeHtml(word)}">${saved ? "已加入單字本" : "加入單字本"}</button><button class="secondary-button" data-action="ai-explain-word" data-word="${escapeHtml(word)}">AI 深度解析</button></div>
    <section class="detail-section quick-section"><div class="detail-section-heading"><div><p class="eyebrow">AT A GLANCE</p><h3>快速理解</h3></div><span class="muted small">先看這裡</span></div>
      ${quick || '<p class="muted">來源沒有提供可顯示的英文詞義。</p>'}
      ${senses.length>2 ? `<p class="muted small">另有 ${senses.length-2} 個主要詞義，收在下方進階內容。</p>` : ""}
    </section>
    <details class="detail-disclosure" open><summary>我的筆記與中文補充</summary>
      <textarea id="wordNote" class="note-editor" placeholder="可補充你想記住的中文意思、搭配詞或自己的例句。">${escapeHtml(saved?.note || "")}</textarea>
      <div class="detail-actions"><button class="secondary-button" data-action="save-note" data-word="${escapeHtml(word)}">儲存筆記</button></div>
    </details>
    ${saved?.machineGloss ? `<p class="machine-gloss-inline muted small">機器翻譯參考：${escapeHtml(saved.machineGloss)}（僅供理解，不等同詞典釋義）</p>` : ""}
    <details class="detail-disclosure"><summary>進階詞義、例句與同義詞</summary>${advanced}${formsHtml}</details>
    <details class="detail-disclosure"><summary>資料來源與授權</summary><p class="attribution">資料來源：<a class="plain-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener">Wiktionary 原始詞條 ↗</a>${license.name ? ` · 授權：${escapeHtml(license.name)}${license.url ? `（<a class="plain-link" href="${escapeHtml(license.url)}" target="_blank" rel="noopener">授權說明</a>）` : ""}` : ""}。詞義與翻譯依來源提供情況而異。</p></details>
  `;
}
function renderAITranslationSupplement(result){
  const panel=$("#detailPanel");if(!panel||panel.hidden||!result)return;
  panel.querySelector(".ai-translation-supplement")?.remove();
  const definitions=(result.definitions||[]).map((item,index)=>'<article class="ai-translation-item"><div class="ai-translation-title">'+escapeHtml(item.partOfSpeech||"詞義 "+(index+1))+'</div><p class="ai-translation-gloss">'+escapeHtml(item.translation||"")+'</p>'+(item.nuance?'<p class="muted small">'+escapeHtml(item.nuance)+'</p>':"")+(item.exampleEnglish?'<p class="ai-example">'+escapeHtml(item.exampleEnglish)+'</p>':"")+(item.exampleChinese?'<p class="muted small">'+escapeHtml(item.exampleChinese)+'</p>':"")+'</article>').join("");
  const section=document.createElement("section");section.className="ai-translation-supplement";
  section.innerHTML='<div class="koreader-heading"><div><p class="eyebrow">LEXI AI</p><h3>AI 中文補充</h3></div><span class="koreader-badge">AI 生成</span></div>'+definitions+(result.caution?'<p class="muted small">'+escapeHtml(result.caution)+'</p>':"")+'<p class="muted small">AI 補充並非原始詞典釋義，請依語境判斷。</p>';
  panel.append(section);
}
async function attachAIWordTranslation(word,payload){
  const config=getAIConfig();if(!config.endpoint||!config.token)return false;
  const saved=state.words.find(x=>x.key===normalizeWord(word));
  const cacheKey="ai-translation-"+normalizeWord(word);
  let result=saved?.aiTranslation||(await idbGet("cache",cacheKey).catch(()=>null))?.translation;
  if(!result){
    const dictionary=flattenFreeDictionaryPayload(payload).slice(0,10).map(s=>({partOfSpeech:s.partOfSpeech,definition:s.definition,examples:(s.examples||[]).slice(0,2)}));
    result=await callLexiAI("translate",{word,dictionary,localGloss:state.currentKoReaderGloss||""});
    await idbPut("cache",{key:cacheKey,translation:result,savedAt:Date.now()}).catch(()=>{});
  }
  state.currentAITranslation=result;
  if(saved&&!saved.aiTranslation){const updated={...saved,aiTranslation:result,updatedAt:Date.now()};await idbPut("words",updated);state.words=state.words.map(x=>x.key===updated.key?updated:x);renderLibrary();}
  renderAITranslationSupplement(result);
  return true;
}
async function attachMachineTranslation(word,payload){
  const hasDictionaryChinese=flattenFreeDictionaryPayload(payload).some(s=>(s.chineseTranslations||[]).length);
  if(hasDictionaryChinese){const saved=state.words.find(x=>x.key===normalizeWord(word));if(saved?.aiTranslation)renderAITranslationSupplement(saved.aiTranslation);return;}
  try{if(await attachAIWordTranslation(word,payload))return;}catch(error){console.info("AI translation unavailable:",error.message);}
  if(state.currentKoReaderGloss)return;
  const panel=$('#detailPanel');if(!panel||panel.hidden)return;
  try{
    const key='mt-'+normalizeWord(word),cached=await idbGet('cache',key).catch(()=>null);let translated=cached?.translation;
    if(!translated){const url='https://api.mymemory.translated.net/get?q='+encodeURIComponent(word)+'&langpair=en%7Czh-TW';const response=await fetch(url,{headers:{Accept:'application/json'}});if(!response.ok)throw new Error('翻譯服務暫時無法使用');const data=await response.json();translated=String(data?.responseData?.translatedText||'').trim();if(!translated||normalizeWord(translated)===normalizeWord(word)||data.responseStatus!==200)throw new Error('沒有取得可用的中文補充');await idbPut('cache',{key,translation:translated,savedAt:Date.now()}).catch(()=>{});}
    state.currentMachineGloss=translated;
    const existing=state.words.find(x=>x.key===normalizeWord(word));if(existing&&!existing.machineGloss){const updated={...existing,machineGloss:translated,machineGlossSource:'mymemory',updatedAt:Date.now()};await idbPut('words',updated);state.words=state.words.map(x=>x.key===updated.key?updated:x);renderLibrary();}
    const section=document.createElement('section');section.className='machine-translation-supplement';section.innerHTML='<div class="koreader-heading"><div><p class="eyebrow">MACHINE TRANSLATION</p><h3>機器翻譯參考</h3></div><span class="koreader-badge">補充</span></div><p>'+escapeHtml(translated)+'</p><p class="muted small">此結果由 MyMemory 機器翻譯提供，不是詞典釋義；單字可能有多種意思，請勿單獨依此判斷用法。</p><p class="muted small">來源：<a href="https://mymemory.translated.net/" target="_blank" rel="noopener">MyMemory</a></p>';panel.append(section);
  }catch(error){console.info('Machine translation unavailable:',error.message);}
}
async function doSearch(rawWord) {
  const word = normalizeWord(rawWord);
  state.currentMachineGloss = "";
  state.currentKoReaderGloss = "";
  state.currentAITranslation = null;
  if (!word || !/^[a-z][a-z' -]*$/i.test(word)) {
    $("#searchHomeMessage").textContent = "請輸入英文字母組成的單字或片語。";
    return;
  }
  $("#searchInput").value = word;
  $("#searchButton").disabled = true;
  switchView("word-detail");
  $("#searchMessage").textContent = "正在查詢詞典資料⋯";
  $("#detailPanel").hidden = true;
  try {
    const result = await fetchPayload(word);
    const validEntries=(result.payload.entries||[]).filter(entry=>(!entry.language?.code||entry.language.code==="en")&&(entry.senses||[]).length>0);
    if(!validEntries.length) throw new Error("找不到「"+word+"」的有效英文詞條。請確認拼字；沒有查到就不會顯示其他單字。");
    const existing = state.words.find(item => item.key === word);
    if (existing && !existing.payload) {
      const updated = { ...existing, payload: result.payload, updatedAt: Date.now() };
      await idbPut("words", updated);
      state.words = state.words.map(item => item.key === word ? updated : item);
      renderLibrary();
    }
    renderDetail(result.payload, word, result.source, result.warning || "");
    await attachKoReaderSupplement(word);
    await attachMachineTranslation(word,result.payload);
    $("#searchMessage").textContent = result.source === "stale-cache" ? "目前無法連線，顯示的是先前快取資料。" : "";
    addRecent(word);
  } catch (error) {
    if (state.koreaderReady) {
      renderDetail({ word, entries: [], source: {} }, word, "local");
      await attachKoReaderSupplement(word);
      if ($("#detailPanel .koreader-supplement")) {
        $("#searchMessage").textContent = "目前無法連線；以下結果來自已安裝的本機英漢詞庫。";
        addRecent(word);
        return;
      }
    }
    $("#searchMessage").textContent = error.message || "查詢失敗，請稍後再試。";
    $("#detailPanel").hidden = false;
    $("#detailPanel").innerHTML = `<div class="empty-state">${escapeHtml(error.message || "查詢失敗")}</div>`;
  } finally {
    $("#searchButton").disabled = false;
  }
}

async function toggleSave(word){
  const key=normalizeWord(word),existing=state.words.find(x=>x.key===key),inBook=existing&&(existing.collectionIds||[]).includes(state.activeCollectionId);
  if(inBook){const updated={...existing,collectionIds:existing.collectionIds.filter(id=>id!==state.activeCollectionId),categories:(existing.categories||[]).filter(id=>collectionCategories().every(c=>c.id!==id)),updatedAt:Date.now()};
    if(updated.collectionIds.length){await idbPut('words',updated);state.words=state.words.map(x=>x.key===key?updated:x);}else{await idbDelete('words',key);state.words=state.words.filter(x=>x.key!==key);}showToast('已從這本單字本移除');
  }else if(existing){const updated={...existing,machineGloss:existing.machineGloss||state.currentMachineGloss||'',aiTranslation:existing.aiTranslation||state.currentAITranslation||null,collectionIds:[...(existing.collectionIds||[]),state.activeCollectionId],updatedAt:Date.now()};await idbPut('words',updated);state.words=state.words.map(x=>x.key===key?updated:x);showToast('已加入目前單字本');
  }else{const record={key,word,payload:state.currentPayload,note:'',koreaderGloss:state.currentKoReaderGloss||'',machineGloss:state.currentMachineGloss||'',aiTranslation:state.currentAITranslation||null,koreaderGlossSource:'koreader-en-zh',collectionIds:[state.activeCollectionId],categories:[],level:'new',createdAt:Date.now(),updatedAt:Date.now()};await idbPut('words',record);state.words.unshift(record);showToast('已加入目前單字本');}
  renderDetail(state.currentPayload,word,'cache');await attachKoReaderSupplement(word);if(state.currentAITranslation)renderAITranslationSupplement(state.currentAITranslation);renderLibrary();renderPractice();
}

async function saveNote(word) {
  const key = normalizeWord(word);
  let record = state.words.find(item => item.key === key);
  const note = $("#wordNote")?.value.trim() || "";
  if (!record) {
    record = { key, word, payload: state.currentPayload, note, machineGloss:state.currentMachineGloss||"", aiTranslation:state.currentAITranslation||null, collectionIds:[state.activeCollectionId], categories: [], level: "new", createdAt: Date.now(), updatedAt: Date.now() };
    state.words.unshift(record);
  } else {
    record = { ...record, payload: state.currentPayload || record.payload, machineGloss:record.machineGloss||state.currentMachineGloss||'', aiTranslation:record.aiTranslation||state.currentAITranslation||null, collectionIds:[...new Set([...(record.collectionIds||[]),state.activeCollectionId])], note, updatedAt: Date.now() };
    state.words = state.words.map(item => item.key === key ? record : item);
  }
  await idbPut("words", record);
  renderLibrary();
  renderPractice();
  showToast(note ? "筆記已儲存" : "已清除筆記");
}

function getMandarinGlosses(record){
  const out=[];const add=value=>{const v=String(value||'').trim();if(v&&!out.includes(v))out.push(v);};
  add(record.note);add(record.koreaderGloss);add(record.machineGloss);for(const item of record.aiTranslation?.definitions||[])add(item.translation);
  if(record.payload)for(const sense of flattenFreeDictionaryPayload(record.payload)){for(const t of [...(sense.mandarinTranslations||[]),...(sense.unspecifiedChineseTranslations||[]),...(sense.chineseTranslations||[])])add(t.word);}
  return out;
}
function getMandarinGloss(record){return getMandarinGlosses(record).join('；');}
function collectionWords(id=state.activeCollectionId){return state.words.filter(w=>(w.collectionIds||[]).includes(id));}
function collectionCategories(id=state.activeCollectionId){return state.categories.filter(c=>c.collectionId===id);}
function renderCollectionSelectors(){
  const opts=state.collections.map(c=>'<option value="'+escapeHtml(c.id)+'">'+escapeHtml(c.name)+'</option>').join('');
  for(const id of ['collectionFilter','cardCollection','quizCollection']){const el=$('#'+id);if(!el)continue;const wanted=id==='collectionFilter'?state.activeCollectionId:(el.value||state.activeCollectionId);el.innerHTML=opts;el.value=state.collections.some(c=>c.id===wanted)?wanted:state.activeCollectionId;}
  renderCategorySelectors();
}
function renderCategorySelectors(){
  for(const [id,collectionId] of [['categoryFilter',state.activeCollectionId],['cardCategory',$('#cardCollection')?.value||state.activeCollectionId],['quizCategory',$('#quizCollection')?.value||state.activeCollectionId]]){
    const el=$('#'+id);if(!el)continue;const cats=collectionCategories(collectionId),wanted=el.value||'all';
    el.innerHTML='<option value="all">全部分類</option>'+cats.map(c=>'<option value="'+escapeHtml(c.id)+'">'+escapeHtml(c.name)+'</option>').join('');el.value=cats.some(c=>c.id===wanted)?wanted:'all';
  }
}

function getQuizPool(collectionId,category){return state.words.filter(w=>(w.collectionIds||[]).includes(collectionId)&&(category==='all'||(w.categories||[]).includes(category))).map(record=>({record,gloss:getMandarinGloss(record)})).filter(x=>!!x.gloss);}
function updateQuizPoolInfo(){const id=$('#quizCollection')?.value||state.activeCollectionId,cat=$('#quizCategory')?.value||'all',pool=getQuizPool(id,cat),v=$('#quizCount')?.value||'10',wanted=v==='all'?pool.length:Number(v),info=$('#quizPoolInfo');if(info)info.textContent='目前這個範圍有 '+pool.length+' 個具有中文提示的單字。'+(pool.length<wanted?'不足 '+wanted+' 題，請增加單字或降低題數。':'本次將出 '+wanted+' 題。');const start=$('#quizStart');if(start)start.disabled=pool.length<2;}
function renderLibrary(){
  const wordsInBook=collectionWords();
  const book=state.collections.find(c=>c.id===state.activeCollectionId);
  $('#libraryCount').textContent=wordsInBook.length+' 個單字 · '+(book?.name||'單字本');
  renderCollectionSelectors();
  const filter=$('#categoryFilter'), cats=collectionCategories(), old=filter.value||'all';
  filter.innerHTML='<option value="all">全部分類</option>'+cats.map(c=>'<option value="'+escapeHtml(c.id)+'">'+escapeHtml(c.name)+'</option>').join('');
  filter.value=cats.some(c=>c.id===old)?old:'all';
  const words=wordsInBook.filter(w=>filter.value==='all'||(w.categories||[]).includes(filter.value));
  const list=$('#libraryList');
  if(!words.length){list.innerHTML='<div class="empty-state">這本單字本目前沒有符合條件的單字。查詢單字後，加入目前單字本即可收藏。</div>';updateSelectionUI();return;}
  list.innerHTML=words.map(record=>{
    const gloss=getMandarinGloss(record)||'中文待補充';
    const tags=(record.categories||[]).map(id=>cats.find(c=>c.id===id)?.name).filter(Boolean);
    const checked=state.selectedWords.has(record.key);
    return '<article class="word-row '+(checked?'selected':'')+'" data-action="open-saved" data-word="'+escapeHtml(record.word)+'" tabindex="0" role="button" aria-label="開啟 '+escapeHtml(record.word)+' 詳細單字頁">'+
      (state.selectionMode?'<input class="word-select" type="checkbox" data-select-word="'+escapeHtml(record.key)+'" aria-label="選取 '+escapeHtml(record.word)+'" '+(checked?'checked':'')+'>':'')+
      '<div class="word-row-main"><div class="word-row-title">'+escapeHtml(record.word)+'</div><div class="word-row-gloss">'+escapeHtml(gloss)+'</div><div class="word-row-meta">'+tags.map(n=>'<span class="mini-tag">'+escapeHtml(n)+'</span>').join('')+'<span class="mini-tag">'+escapeHtml(record.level||'new')+'</span></div></div>'+
      '<button class="tiny-button danger-text" data-action="remove-saved" data-word="'+escapeHtml(record.word)+'" aria-label="移除 '+escapeHtml(record.word)+'">移除</button></article>';
  }).join(''); updateSelectionUI();
}
function updateSelectionUI(){
  const visible=[...document.querySelectorAll('[data-select-word]')], count=state.selectedWords.size;
  $('#selectedCount').textContent='已選 '+count+' 個';
  $('#selectionToolbar').hidden=!state.selectionMode;
  $('#selectionToolbar').classList.toggle('has-selection',count>0);
  $('#toggleSelection').textContent=state.selectionMode?'完成選取':'選取';
  $('#selectAllWords').checked=visible.length>0&&visible.every(el=>state.selectedWords.has(el.dataset.selectWord));
}
async function createCollection(){
  const name=window.prompt('新單字本名稱（例如：學測核心字、閱讀單字）')?.trim();if(!name)return;
  if(state.collections.some(c=>c.name.toLowerCase()===name.toLowerCase())){showToast('同名單字本已存在');return;}
  const item={id:'collection-'+(crypto.randomUUID?.()||Date.now()),name,createdAt:Date.now()};
  await idbPut('collections',item);state.collections.push(item);state.activeCollectionId=item.id;state.selectionMode=false;state.selectedWords.clear();
  renderCollectionSelectors();$("#cardCollection").value=item.id;$("#quizCollection").value=item.id;renderCategorySelectors();renderLibrary();renderPractice();updateQuizPoolInfo();showToast('已建立單字本「'+name+'」');
}
async function createCategory(){
  const book=state.collections.find(c=>c.id===state.activeCollectionId);
  const name=window.prompt(state.selectedWords.size?'建立分類並加入已選取的 '+state.selectedWords.size+' 個單字：':'分類名稱（例如：段考一、閱讀常見字）')?.trim();if(!name)return;
  if(collectionCategories().some(c=>c.name.toLowerCase()===name.toLowerCase())){showToast('這本單字本已有同名分類');return;}
  const category={id:'cat-'+(crypto.randomUUID?.()||Date.now()),name,collectionId:state.activeCollectionId,createdAt:Date.now()};
  await idbPut('categories',category);state.categories.push(category);
  if(state.selectedWords.size){const selected=new Set(state.selectedWords);const updated=collectionWords().map(w=>selected.has(w.key)?{...w,categories:[...new Set([...(w.categories||[]),category.id])],updatedAt:Date.now()}:w);
    await Promise.all(updated.filter(w=>selected.has(w.key)).map(w=>idbPut('words',w)));const map=new Map(updated.map(w=>[w.key,w]));state.words=state.words.map(w=>map.get(w.key)||w);
    state.selectedWords.clear();showToast('已建立「'+name+'」，加入 '+selected.size+' 個單字');
  }else showToast('已在「'+(book?.name||'單字本')+'」建立分類「'+name+'」');
  renderCategorySelectors();renderLibrary();
}

async function manualAdd() {
  const raw = window.prompt("輸入要加入單字本的英文單字");
  const word = normalizeWord(raw);
  if (!word) return;
  if (!/^[a-z][a-z' -]*$/i.test(word)) {
    showToast("請輸入英文單字或片語");
    return;
  }
  const key = word;
  const existing=state.words.find(item=>item.key===key);
  if(existing){if((existing.collectionIds||[]).includes(state.activeCollectionId)){showToast("這個單字已在目前單字本中");return;}const updated={...existing,collectionIds:[...(existing.collectionIds||[]),state.activeCollectionId],updatedAt:Date.now()};await idbPut("words",updated);state.words=state.words.map(item=>item.key===key?updated:item);renderLibrary();showToast("已加入目前單字本");return;}
  const note = window.prompt("中文意思或個人筆記（可留空）") || "";
  const record = { key, word, payload: null, note: note.trim(), collectionIds:[state.activeCollectionId], categories: [], level: "new", createdAt: Date.now(), updatedAt: Date.now() };
  await idbPut("words", record);
  state.words.unshift(record);
  renderLibrary();
  renderPractice();
  showToast("已新增；查詢後可補上詞典資料");
}

async function exportBackup() {
  const backup = {
    format: "lexi-backup-v1",
    exportedAt: new Date().toISOString(),
    words: state.words,
    collections: state.collections,
    categories: state.categories,
    recent: state.recent
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `lexi-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  showToast("備份檔已匯出");
}

async function importBackup(file) {
  if (!file) return;
  try {
    const backup = JSON.parse(await file.text());
    if (backup.format !== "lexi-backup-v1" || !Array.isArray(backup.words) || !Array.isArray(backup.categories)) {
      throw new Error("檔案格式不符合 Lexi 備份格式。");
    }
    const existing = new Map(state.words.map(record => [record.key, record]));
    for (const imported of backup.words) {
      const word = normalizeWord(imported.word || imported.key);
      if (!word) continue;
      const key = normalizeWord(imported.key || word);
      const current = existing.get(key);
      const newer = !current || (imported.updatedAt || imported.createdAt || 0) >= (current.updatedAt || current.createdAt || 0);
      if (newer) await idbPut("words", { ...imported, key, word, collectionIds:Array.isArray(imported.collectionIds)&&imported.collectionIds.length?imported.collectionIds:[state.activeCollectionId], categories: Array.isArray(imported.categories) ? imported.categories : [] });
    }
    const collectionIds=new Set(state.collections.map(item=>item.id));
    for(const collection of Array.isArray(backup.collections)?backup.collections:[])if(collection?.id&&collection?.name&&!collectionIds.has(collection.id))await idbPut("collections",collection);
    const categoryIds = new Set(state.categories.map(item => item.id));
    for (const category of backup.categories) {
      if (category?.id && category?.name && !categoryIds.has(category.id)) await idbPut("categories", {...category,collectionId:category.collectionId||state.activeCollectionId});
    }
    for (const item of Array.isArray(backup.recent) ? backup.recent : []) {
      const key = normalizeWord(item.word || item.key);
      if (key) {
        const current = await idbGet("recent", key);
        if (!current || (item.at || 0) > (current.at || 0)) await idbPut("recent", { ...item, key, word: item.word || key });
      }
    }
    state.words = await idbGetAll("words");
    state.categories = await idbGetAll("categories");
    state.collections = await idbGetAll("collections");
    if(!state.collections.length){const legacy={id:"collection-default",name:"我的單字本",createdAt:Date.now()};await idbPut("collections",legacy);state.collections=[legacy];}
    state.activeCollectionId=state.collections[0].id;
    state.recent = await idbGetAll("recent");
    state.recent.sort((a, b) => b.at - a.at);
    state.recent = state.recent.slice(0, 8);
    renderRecent();
    renderCollectionSelectors();
    renderLibrary();
    renderPractice();
    showToast("備份已匯入（以較新的資料為準）");
  } catch (error) {
    showToast(error.message || "匯入失敗");
  } finally {
    $("#importFile").value = "";
  }
}

function practiceRecords(){const id=$('#cardCollection')?.value||state.activeCollectionId,cat=$('#cardCategory')?.value||'all';return [...state.words].filter(w=>(w.collectionIds||[]).includes(id)&&(cat==='all'||(w.categories||[]).includes(cat))).sort((a,b)=>(a.word||'').localeCompare(b.word||''));}

function renderCard() {
  const area = $("#flashcardArea");
  const records = practiceRecords();
  $("#cardProgress").textContent = records.length ? `${state.cardIndex + 1} / ${records.length}` : "0 / 0";
  if (!records.length) {
    area.innerHTML = '<div class="empty-state">先在單字本加入一些單字。</div>';
    return;
  }
  state.cardIndex = state.cardIndex % records.length;
  const record = records[state.cardIndex];
  const gloss = getMandarinGloss(record);
  area.innerHTML = `<button class="flashcard ${state.cardRevealed ? "revealed" : ""}" data-action="card-reveal" aria-label="翻轉單字卡"><span class="eyebrow">${state.cardRevealed ? "ANSWER" : "RECALL"}</span><div class="flashcard-word">${escapeHtml(record.word)}</div>${state.cardRevealed ? `<div class="flashcard-answer">${escapeHtml(gloss || "中文待補充，點擊單字可編輯筆記")}</div><span class="flashcard-hint">${escapeHtml(record.note ? "個人筆記" : record.koreaderGloss ? "KOReader 詞庫" : "來源中文翻譯")}</span>` : '<span class="flashcard-hint">先回想中文意思，再翻開答案</span>'}</button><div class="flashcard-controls"><button class="secondary-button" data-action="card-prev">上一張</button><button class="primary-button" data-action="card-reveal">${state.cardRevealed ? "隱藏答案" : "翻開答案"}</button><button class="secondary-button" data-action="card-next">下一張</button></div><div class="flashcard-controls"><button class="tiny-button" data-action="card-level" data-level="learning">標記：學習中</button><button class="tiny-button" data-action="card-level" data-level="known">標記：熟悉</button></div>`;
}

function startQuiz(){
  const id=$('#quizCollection')?.value||state.activeCollectionId,cat=$('#quizCategory')?.value||'all',direction=$('#quizDirection')?.value||'en-zh';state.quizDirection=direction;
  const pool=getQuizPool(id,cat).sort(()=>Math.random()-.5),v=$('#quizCount')?.value||'10',limit=v==='all'?pool.length:Number(v),selected=pool.slice(0,Math.max(1,limit));
  if(selected.length<2){state.quiz=[];renderQuiz();return;}
  state.quiz=selected.map(item=>{const candidates=pool.filter(x=>x.record.key!==item.record.key),options=[item,...candidates.slice(0,3)].sort(()=>Math.random()-.5);return {...item,options,correctKey:item.record.key};});
  state.quizIndex=0;state.quizAnswered=false;state.quizScore=0;state.quizChoice=null;renderQuiz();
}
function renderQuiz(){
  const area=$('#quizArea');if(state.quiz.length<2){$('#quizProgress').textContent='';area.innerHTML='<div class="empty-state">符合條件的單字不足 2 個，請檢查單字本、分類或中文提示。</div>';return;}
  if(state.quizIndex>=state.quiz.length){$('#quizProgress').textContent=state.quiz.length+' / '+state.quiz.length;area.innerHTML='<div class="empty-state"><strong>本輪完成</strong><p>答對 '+state.quizScore+' / '+state.quiz.length+' 題。</p><button class="primary-button" data-action="quiz-restart">再測一次</button><button class="secondary-button" data-action="quiz-return">返回測驗設定</button></div>';return;}
  const q=state.quiz[state.quizIndex];$('#quizProgress').textContent=(state.quizIndex+1)+' / '+state.quiz.length;const prompt=state.quizDirection==='zh-en'?q.gloss:q.record.word,optionText=x=>state.quizDirection==='zh-en'?x.record.word:x.gloss;
  area.innerHTML='<div class="quiz-question"><p class="eyebrow">'+(state.quizDirection==='zh-en'?'中文 → 英文':'英文 → 中文')+'</p><div class="quiz-word">'+escapeHtml(prompt)+'</div><p class="muted small">選出最符合的答案</p>'+q.options.map(x=>{const correct=x.record.key===q.correctKey,cls=state.quizAnswered&&correct?'correct':state.quizAnswered&&x.record.key===state.quizChoice?'wrong':'';return '<button class="quiz-option '+cls+'" data-action="quiz-answer" data-key="'+escapeHtml(x.record.key)+'" '+(state.quizAnswered?'disabled':'')+'>'+escapeHtml(optionText(x))+'</button>';}).join('')+(state.quizAnswered?'<p class="search-message">'+(state.quizChoice===q.correctKey?'答對了。':'正確答案：'+escapeHtml(q.record.word)+' · '+escapeHtml(q.gloss))+'</p><button class="primary-button" data-action="quiz-next">'+(state.quizIndex===state.quiz.length-1?'查看結果':'下一題')+'</button>':'')+'</div>';
}

function renderPractice() {
  renderCard();
}

function setPracticeTab(tab) {
  state.activePractice = tab;
  renderCard();
}

function speakWord(word) {
  if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
    showToast("此瀏覽器不支援系統語音");
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(word);
  const voices = window.speechSynthesis.getVoices();
  utterance.voice = voices.find(voice => voice.lang?.toLowerCase().startsWith("en-gb"))
    || voices.find(voice => voice.lang?.toLowerCase().startsWith("en-us")) || null;
  utterance.lang = utterance.voice?.lang || "en-GB";
  utterance.rate = 0.88;
  window.speechSynthesis.speak(utterance);
  showToast("使用系統語音播放（非字典原生錄音）");
}

async function openSavedWord(word) {
  const record=state.words.find(item=>item.key===normalizeWord(word));
  if(!record)return;
  state.currentKoReaderGloss=record.koreaderGloss||"";
  state.currentMachineGloss=record.machineGloss||"";
  state.currentAITranslation=record.aiTranslation||null;
  switchView("word-detail");
  $("#searchInput").value=record.word;
  $("#searchMessage").textContent=record.payload?"":"正在載入單字資料⋯";
  if(record.payload){renderDetail(record.payload,record.word,"cache");$("#searchMessage").textContent="";await attachKoReaderSupplement(record.word);if(record.aiTranslation)renderAITranslationSupplement(record.aiTranslation);return;}
  await doSearch(record.word);
}
async function removeSaved(word){
  const key=normalizeWord(word),record=state.words.find(x=>x.key===key);if(!record)return;
  const ids=(record.collectionIds||[]).filter(id=>id!==state.activeCollectionId);
  if(ids.length){const updated={...record,collectionIds:ids,categories:(record.categories||[]).filter(id=>state.categories.some(c=>c.id===id&&c.collectionId!==state.activeCollectionId)),updatedAt:Date.now()};await idbPut('words',updated);state.words=state.words.map(x=>x.key===key?updated:x);}
  else{await idbDelete('words',key);state.words=state.words.filter(x=>x.key!==key);}
  renderLibrary();renderPractice();showToast('已從目前單字本移除');
}

async function handleAction(button) {
  const action = button.dataset.action;
  const word = button.dataset.word;
  switch (action) {
    case "recent-search": await doSearch(word); break;
    case "toggle-save": await toggleSave(word); break;
    case "save-note": await saveNote(word); break;
    case "speak": speakWord(word); break;
    case "go-library": switchView("library"); break;
    case "open-saved": await openSavedWord(word); break;
    case "remove-saved": await removeSaved(word); break;
    case "card-prev": { const n=practiceRecords().length; state.cardIndex=(state.cardIndex-1+Math.max(1,n))%Math.max(1,n);state.cardRevealed=false;renderCard();break;}
    case "card-next": { const n=practiceRecords().length;state.cardIndex=(state.cardIndex+1)%Math.max(1,n);state.cardRevealed=false;renderCard();break;}
    case "card-reveal": state.cardRevealed = !state.cardRevealed; renderCard(); break;
    case "card-level": {
      const record = practiceRecords()[state.cardIndex];
      if (record) {
        const updated = { ...record, level: button.dataset.level, updatedAt: Date.now() };
        await idbPut("words", updated);
        state.words = state.words.map(item => item.key === updated.key ? updated : item);
        showToast(button.dataset.level === "known" ? "已標記為熟悉" : "已標記為學習中");
        renderLibrary();
      }
      break;
    }
    case "quiz-answer": {
      if (state.quizAnswered) break;
      const question = state.quiz[state.quizIndex];
      state.quizChoice = button.dataset.key;
      state.quizAnswered = true;
      if (state.quizChoice === question.correctKey) state.quizScore++;
      renderQuiz();
      break;
    }
    case "quiz-next": state.quizIndex++; state.quizAnswered = false; state.quizChoice = null; renderQuiz(); break;
    case "quiz-restart": startQuiz(); break;
    case "quiz-return": switchView("quiz"); break;
    case "ai-explain-word": openAIForWord(word); break;
    case "ai-cloze-answer": {
      const qi=Number(button.dataset.qIndex),oi=Number(button.dataset.optionIndex);
      if(state.aiClozeAnswers[qi]===undefined&&state.aiCloze?.questions?.[qi]?.options?.[oi]!==undefined){state.aiClozeAnswers[qi]=oi;renderAICloze();}
      break;
    }
  }
}

let autocompleteTimer=null;
async function localPrefixSuggestions(prefix){
  const found=state.words.filter(w=>w.word?.toLowerCase().startsWith(prefix)).map(w=>w.word);
  if(state.koreaderReady){
    for(const storeName of ['koreaderEntries','koreaderAliases']){
      try{const rows=await new Promise((resolve,reject)=>{const tx=state.db.transaction(storeName,'readonly'),index=tx.objectStore(storeName).index('wordKey'),request=index.openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));const out=[];request.onsuccess=()=>{const cursor=request.result;if(cursor&&out.length<16){out.push(cursor.value.word);cursor.continue();}else resolve(out);};request.onerror=()=>reject(request.error);});found.push(...rows);}catch{}
    }
  }
  return [...new Set(found.filter(w=>w&&w.toLowerCase().startsWith(prefix)))].slice(0,12);
}
async function fetchWordSuggestions(prefix){
  const value=normalizeWord(prefix);if(!/^[a-z][a-z'-]*$/i.test(value))return [];
  try{const response=await fetch('https://api.datamuse.com/sug?s='+encodeURIComponent(value)+'&max=18');if(!response.ok)throw new Error('suggestion service unavailable');const rows=await response.json();const exact=rows.map(x=>x.word).filter(w=>w&&w.toLowerCase().startsWith(value)).slice(0,12);return exact.length?exact:await localPrefixSuggestions(value);}catch{return await localPrefixSuggestions(value);}
}
function bindAutocomplete(){
  const input=$('#searchInput'),list=$('#wordSuggestions');if(!input||!list)return;
  input.addEventListener('input',()=>{clearTimeout(autocompleteTimer);const prefix=input.value.trim();if(!prefix){list.innerHTML='';list.hidden=true;return;}autocompleteTimer=setTimeout(async()=>{const words=await fetchWordSuggestions(prefix);if(input.value.trim()!==prefix)return;list.innerHTML=words.map(w=>'<button type="button" class="word-suggestion" role="option" data-suggestion-word="'+escapeHtml(w)+'">'+escapeHtml(w)+'</button>').join('');list.hidden=!words.length;},180);});
  list.addEventListener('click',event=>{const item=event.target.closest('[data-suggestion-word]');if(!item)return;const word=item.dataset.suggestionWord;input.value=word;list.hidden=true;list.innerHTML='';doSearch(word);});
  document.addEventListener('click',event=>{if(!event.target.closest('#searchForm')&&!event.target.closest('#wordSuggestions'))list.hidden=true;});
}
function bindSelectionTranslation(){
  const popup=$('#selectionTranslate'),button=$('#selectionTranslateButton');let last='';
  document.addEventListener('selectionchange',()=>{setTimeout(()=>{const selected=window.getSelection()?.toString().trim()||'';if(!selected||selected.length>45||!/^[A-Za-z][A-Za-z' -]*$/.test(selected)||state.activeView==='search'&&selected.length===0){popup.hidden=true;return;}const range=window.getSelection().rangeCount?window.getSelection().getRangeAt(0):null;if(!range){popup.hidden=true;return;}last=selected;button.textContent='查詢：'+selected;const rect=range.getBoundingClientRect();popup.style.left=Math.max(8,Math.min(window.innerWidth-150,rect.left+rect.width/2-70))+'px';popup.style.top=Math.max(8,rect.top-46)+'px';popup.hidden=false;},180);});
  const showWord=(word,rect)=>{last=word;button.textContent='查詢：'+word;popup.style.left=Math.max(8,Math.min(window.innerWidth-170,rect.left+rect.width/2-78))+'px';popup.style.top=Math.max(8,rect.top-46)+'px';popup.hidden=false;};
  document.addEventListener('click',event=>{if(!event.target.closest('.definition,.example-block,.quick-definition,.translation-text'))return;const x=event.clientX,y=event.clientY;let range=null;try{range=document.caretRangeFromPoint?.(x,y)||null;}catch{}if(!range)return;const node=range.startContainer;if(node.nodeType!==3)return;const value=node.nodeValue||'',offset=range.startOffset;const match=[...value.matchAll(/[A-Za-z][A-Za-z'-]*/g)].find(m=>offset>=m.index&&offset<=m.index+m[0].length);if(!match)return;const word=match[0];if(word.length<2)return;const wordRange=document.createRange();wordRange.setStart(node,match.index);wordRange.setEnd(node,match.index+word.length);showWord(word,wordRange.getBoundingClientRect());});
  button.addEventListener('mousedown',event=>event.preventDefault());
  button.addEventListener('click',()=>{const word=last;popup.hidden=true;if(word){$('#searchInput').value=word;doSearch(word);}});
  document.addEventListener('scroll',()=>{popup.hidden=true;},{passive:true});
}

function renderAIConversation(){
  const area=$("#aiConversation");if(!area)return;
  if(!state.aiConversation.length){area.innerHTML='<div class="empty-state">可以問單字、片語、文法、句型或翻譯問題。AI 會盡量解釋原因，而不只給答案。</div>';return;}
  area.innerHTML=state.aiConversation.map(item=>{
    if(item.role==="user")return '<article class="ai-message user"><div class="ai-message-label">你</div><p>'+escapeHtml(item.content)+'</p></article>';
    const result=item.result||{},sections=(result.sections||[]).map(x=>'<section class="ai-answer-section"><h4>'+escapeHtml(x.heading)+'</h4><p>'+escapeHtml(x.content)+'</p></section>').join("");
    const examples=(result.examples||[]).map(x=>'<div class="ai-example-card"><p class="ai-example">'+escapeHtml(x.english)+'</p><p class="muted small">'+escapeHtml(x.chinese)+'</p>'+(x.note?'<p class="muted small">'+escapeHtml(x.note)+'</p>':"")+'</div>').join("");
    return '<article class="ai-message assistant"><div class="ai-message-label">LEXI AI · '+escapeHtml(result.title||"英文助理")+'</div><p class="ai-answer-text">'+escapeHtml(result.answer||item.content)+'</p>'+sections+examples+'</article>';
  }).join("");
  area.scrollTop=area.scrollHeight;
}
async function runAIAsk(){
  const input=$("#aiPrompt"),button=$("#aiAskButton"),prompt=input.value.trim();if(!prompt)return;
  const history=state.aiConversation.slice(-4).map(x=>({role:x.role,content:String(x.content||'').slice(0,1000)}));
  state.aiConversation.push({role:"user",content:prompt});renderAIConversation();input.value="";button.disabled=true;button.textContent="思考中…";
  try{
    const result=await callLexiAI("ask",{prompt,mode:$("#aiTaskMode").value,history,context:state.aiContext||""});
    state.aiConversation.push({role:"assistant",content:result.answer,result});state.aiContext="";renderAIConversation();
  }catch(error){state.aiConversation.push({role:"assistant",content:error.message,result:{title:"暫時無法回答",answer:error.message,sections:[],examples:[]}});renderAIConversation();}
  finally{button.disabled=false;button.textContent="送出問題";}
}
function renderAICloze(){
  const area=$("#aiClozeResult");if(!area)return;
  const result=state.aiCloze;if(!result){area.innerHTML="";return;}
  const answered=Object.keys(state.aiClozeAnswers).length;
  const questions=(result.questions||[]).map((q,index)=>{
    const selectedIndex=state.aiClozeAnswers[index],selected=selectedIndex===undefined?null:q.options[selectedIndex],correct=selected===q.answer;
    const options=q.options.map((option,optionIndex)=>{
      let cls="ai-cloze-option";
      if(selectedIndex!==undefined&&option===q.answer)cls+=" correct";
      else if(selectedIndex===optionIndex&&!correct)cls+=" wrong";
      return '<button class="'+cls+'" data-action="ai-cloze-answer" data-q-index="'+index+'" data-option-index="'+optionIndex+'" '+(selectedIndex!==undefined?"disabled":"")+'>'+escapeHtml(option)+'</button>';
    }).join("");
    const selectedReason=selectedIndex===undefined?"":(correct?'<p class="ai-feedback correct">答對了。</p>':'<p class="ai-feedback wrong">正確答案：'+escapeHtml(q.answer)+'</p>');
    const distractor=(q.distractors||[]).find(x=>x.option===selected);
    const detail=selectedIndex===undefined?"":'<div class="ai-cloze-explanation"><p>'+escapeHtml(q.explanation)+'</p>'+(distractor?'<p class="muted small">你選的選項：'+escapeHtml(distractor.reason)+'</p>':"")+'</div>';
    return '<article class="ai-cloze-question"><div class="ai-cloze-question-title">第 '+q.number+' 題</div><div class="ai-cloze-options">'+options+'</div>'+selectedReason+detail+'</article>';
  }).join("");
  const score=state.aiCloze.questions.filter((q,index)=>state.aiClozeAnswers[index]!==undefined&&q.options[state.aiClozeAnswers[index]]===q.answer).length;
  area.innerHTML='<article class="ai-cloze-paper"><div class="ai-cloze-paper-heading"><div><p class="eyebrow">AI CLOZE PRACTICE</p><h3>'+escapeHtml(result.title)+'</h3></div><span class="koreader-badge">'+escapeHtml(result.level)+'</span></div><p class="ai-cloze-passage">'+escapeHtml(result.passage)+'</p><p class="muted small">作答 '+answered+' / '+result.questions.length+' 題</p></article>'+questions.join("")+(answered===result.questions.length?'<div class="ai-cloze-score"><strong>本篇完成：'+score+' / '+result.questions.length+' 題答對</strong><p class="muted small">題目由 AI 生成，解析可作為學習參考；若發現語意不自然或答案有爭議，請回報以便改善題目規則。</p><button class="secondary-button" id="aiClozeRegenerate">再生成一篇</button></div>':"");
  const again=$("#aiClozeRegenerate");if(again)again.addEventListener("click",()=>generateAICloze());
}
async function generateAICloze(){
  const button=$("#aiClozeGenerate");button.disabled=true;button.textContent="正在出題…";
  $("#aiClozeResult").innerHTML='<div class="empty-state">AI 正在撰寫文章、設計選項並檢查答案，通常需要一些時間。</div>';
  try{
    const result=await callLexiAI("cloze",{level:$("#aiClozeLevel").value,count:Number($("#aiClozeCount").value),targetWords:$("#aiClozeWords").value.trim()});
    state.aiCloze=result;state.aiClozeAnswers={};renderAICloze();
  }catch(error){$("#aiClozeResult").innerHTML='<div class="empty-state">'+escapeHtml(error.message)+'</div>';}
  finally{button.disabled=false;button.textContent="生成文意選填";}
}
function openAIForWord(word){
  const defs=flattenFreeDictionaryPayload(state.currentPayload).slice(0,10).map(x=>({partOfSpeech:x.partOfSpeech,definition:x.definition,examples:(x.examples||[]).slice(0,2)}));
  state.aiContext=JSON.stringify({word,dictionary:defs,localChinese:state.currentKoReaderGloss||"",existingChinese:state.currentAITranslation?.definitions||[]});
  $("#aiTaskMode").value="explain";
  $("#aiPrompt").value='請深入解析單字 "'+word+'"：整理核心語意、不同詞性與常見用法、搭配詞、例句，以及容易混淆的近義詞。請以理解為主，不要只列翻譯。';
  switchView("ai");$("#aiPrompt").focus();
}
function loadAISettings(){
  const config=getAIConfig();$("#aiEndpoint").value=config.endpoint;$("#aiAccessToken").value=config.token;updateAIConfigStatus();
}
function updateAIConfigStatus(){
  const status=$("#aiConfigStatus");if(!status)return;
  const config=getAIConfig();status.textContent=config.endpoint&&config.token?"已在此瀏覽器儲存服務網址與存取金鑰。":"尚未設定 AI 服務；字典原有功能仍可正常使用。";
}
async function saveAISettings(){
  try{saveAIConfig({endpoint:$("#aiEndpoint").value,token:$("#aiAccessToken").value});updateAIConfigStatus();showToast("AI 設定已儲存在此裝置");}
  catch(error){showToast(error.message);}
}
async function checkAIConnection(){
  const status=$("#aiConfigStatus");status.textContent="正在測試連線…";
  try{const result=await testLexiAI();status.textContent="Worker 連線成功 · API 金鑰欄位已設定（尚未實際呼叫模型）· "+result.model+"（一般）／"+result.deepModel+"（文法與出題）";showToast("AI 服務連線成功");}
  catch(error){status.textContent=error.message;showToast("AI 服務連線失敗");}
}

function bindEvents() {
  $("#navBack").addEventListener("click",goBack);
  let swipeStartX=0,swipeStartY=0;
  document.addEventListener('touchstart',event=>{const t=event.changedTouches[0];swipeStartX=t.clientX;swipeStartY=t.clientY;},{passive:true});
  document.addEventListener('touchend',event=>{const t=event.changedTouches[0],dx=t.clientX-swipeStartX,dy=t.clientY-swipeStartY;if(state.activeView!=='search'&&swipeStartX<28&&dx>95&&Math.abs(dy)<70)goBack();},{passive:true});

  $("#searchForm").addEventListener("submit", event => {
    event.preventDefault();
    $("#wordSuggestions").hidden=true;
    doSearch($("#searchInput").value);
  });
  bindAutocomplete();
  bindSelectionTranslation();
  const drawer = $("#appDrawer"), backdrop = $("#drawerBackdrop");
  const closeDrawer = () => { drawer.classList.remove("open"); backdrop.hidden = true; drawer.setAttribute("aria-hidden","true"); $("#drawerOpen").setAttribute("aria-expanded","false"); };
  const openDrawer = () => { drawer.classList.add("open"); backdrop.hidden = false; drawer.setAttribute("aria-hidden","false"); $("#drawerOpen").setAttribute("aria-expanded","true"); };
  $("#drawerOpen").addEventListener("click", openDrawer);
  $("#drawerClose").addEventListener("click", closeDrawer);
  backdrop.addEventListener("click", closeDrawer);
  $$("[data-view]").forEach(button => button.addEventListener("click", () => { switchView(button.dataset.view); closeDrawer(); }));
  const quickBackdrop=$("#quickLookupBackdrop");
  $("#quickLookupOpen").addEventListener("click",()=>{quickBackdrop.hidden=false;requestAnimationFrame(()=>$("#quickLookupInput").focus());});
  $("#quickLookupClose").addEventListener("click",()=>{quickBackdrop.hidden=true;});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"){if(!quickBackdrop.hidden)quickBackdrop.hidden=true;else if(drawer.classList.contains("open"))closeDrawer();else if(state.activeView!=="search")goBack();}});
  quickBackdrop.addEventListener("click",event=>{if(event.target===quickBackdrop)quickBackdrop.hidden=true;});
  $("#quickLookupForm").addEventListener("submit",event=>{event.preventDefault();const value=$("#quickLookupInput").value;quickBackdrop.hidden=true;$("#searchInput").value=value;doSearch(value);});
  $("#quizStart").addEventListener("click",()=>{startQuiz();if(state.quiz.length){switchView("quiz-run");}else showToast("符合條件的單字不足，至少需要 2 個有中文提示的單字。")});
  $("#quizExit").addEventListener("click",()=>switchView("quiz"));
  $("#quizCategory").addEventListener("change",updateQuizPoolInfo);
  $("#quizCollection").addEventListener("change",()=>{renderCategorySelectors();updateQuizPoolInfo();});
  $("#collectionFilter").addEventListener("change",()=>{state.activeCollectionId=$("#collectionFilter").value;state.selectedWords.clear();state.selectionMode=false;renderCategorySelectors();renderLibrary();renderPractice();updateQuizPoolInfo();});
  $("#cardCollection").addEventListener("change",()=>{renderCategorySelectors();state.cardIndex=0;state.cardRevealed=false;renderCard();});
  $("#createCollection").addEventListener("click",()=>createCollection().catch(e=>showToast(e.message)));
  $("#quizCount").addEventListener("change",updateQuizPoolInfo);
  $("#quizDirection").addEventListener("change",updateQuizPoolInfo);
  $$("[data-practice]").forEach(button => button.addEventListener("click", () => setPracticeTab(button.dataset.practice)));
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-action]");
    if (button) { if(button.matches(".word-row") && event.target.closest("input,button"))return; handleAction(button).catch(error => showToast(error.message || "操作失敗")); }
  });
  $("#clearRecent").addEventListener("click", async () => {
    await idbClear("recent");
    state.recent = [];
    renderRecent();
    showToast("查詢紀錄已清除");
  });
  $("#manualAdd").addEventListener("click", () => manualAdd().catch(error => showToast(error.message)));
  $("#createCategory").addEventListener("click", () => createCategory().catch(error => showToast(error.message)));
  $("#toggleSelection").addEventListener("click",()=>{state.selectionMode=!state.selectionMode;if(!state.selectionMode)state.selectedWords.clear();renderLibrary();});
  $("#categoryFilter").addEventListener("change", renderLibrary);
  $("#selectAllWords").addEventListener("change",event=>{
    const visible=[...document.querySelectorAll("[data-select-word]")].map(input=>input.dataset.selectWord);
    if(event.target.checked)visible.forEach(key=>state.selectedWords.add(key));else visible.forEach(key=>state.selectedWords.delete(key));
    renderLibrary();
  });
  $("#libraryList").addEventListener("change",event=>{
    const input=event.target.closest("[data-select-word]");if(!input)return;
    if(input.checked)state.selectedWords.add(input.dataset.selectWord);else state.selectedWords.delete(input.dataset.selectWord);
    updateSelectionUI();
  });
  $("#clearSelection").addEventListener("click",()=>{state.selectedWords.clear();renderLibrary();});
  $("#cardCategory").addEventListener("change",()=>{state.cardIndex=0;state.cardRevealed=false;renderCard();});

  $("#koreaderImport").addEventListener("click", () => $("#koreaderZip").click());
  $("#koreaderZip").addEventListener("change", event => importKoReaderDictionary(event.target.files?.[0]));
  $("#exportBackup").addEventListener("click", exportBackup);
  $("#settingsExport").addEventListener("click", exportBackup);
  const openImport = () => $("#importFile").click();
  $("#importBackup").addEventListener("click", openImport);
  $("#settingsImport").addEventListener("click", openImport);
  $("#importFile").addEventListener("change", event => importBackup(event.target.files?.[0]));
  const flashArea=$("#flashcardArea");let touchStartX=0;
  flashArea.addEventListener("touchstart",event=>{touchStartX=event.changedTouches[0].clientX;},{passive:true});
  flashArea.addEventListener("touchend",event=>{const dx=event.changedTouches[0].clientX-touchStartX;if(Math.abs(dx)>55){const records=practiceRecords();if(records.length){state.cardIndex=(state.cardIndex+(dx<0?1:-1)+records.length)%records.length;state.cardRevealed=false;renderCard();}}},{passive:true});
  $("#themeToggle").addEventListener("click", () => {
    const dark=document.body.classList.toggle("dark");
    localStorage.setItem("lexi-theme",dark?"dark":"light");
    $("#themeToggle").setAttribute("aria-label",dark?"切換淺色模式":"切換深色模式");
  });
  if (localStorage.getItem("lexi-theme") === "dark") document.body.classList.add("dark");
  $("#themeToggle").setAttribute("aria-label",document.body.classList.contains("dark")?"切換淺色模式":"切換深色模式");
  $("#openAICloze").addEventListener("click",()=>switchView("ai"));
  $("#aiChatForm").addEventListener("submit",event=>{event.preventDefault();runAIAsk();});
  $("#aiClozeGenerate").addEventListener("click",generateAICloze);
  $("#aiSaveSettings").addEventListener("click",saveAISettings);
  $("#aiTestConnection").addEventListener("click",checkAIConnection);
  $("#aiClearConversation").addEventListener("click",()=>{state.aiConversation=[];state.aiContext="";renderAIConversation();});
  window.addEventListener("online", setConnectionStatus);
  window.addEventListener("offline", setConnectionStatus);
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !["https:", "http:"].includes(location.protocol)) return;
  try { await navigator.serviceWorker.register("./sw.js", { scope: "./" }); }
  catch (error) { console.warn("Service worker registration failed:", error); }
}

async function init() {
  try {
    bindEvents();
    loadAISettings();
    renderAIConversation();
    try {
      state.db = await openDatabase();
      await loadState();
    } catch (storageError) {
      console.error("Local storage unavailable; search remains active:", storageError);
      $("#searchMessage").textContent = "本機儲存目前無法使用；查詢仍可嘗試線上進行，但收藏與備份暫時不可用。";
      state.words = [];
      state.categories = [];
      state.collections = [];
      state.recent = [];
      renderLibrary();
      renderRecent();
      renderPractice();
    }
    setConnectionStatus();
    registerServiceWorker();
    if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
  } catch (error) {
    console.error(error);
    $("#searchMessage").textContent = `Lexi 無法初始化本機資料庫：${error.message || "未知錯誤"}`;
  }
}

init();
