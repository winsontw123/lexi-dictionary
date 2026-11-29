const utf8 = new TextDecoder("utf-8");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"\']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"' : "&quot;", [String.fromCharCode(39)]: "&#39;" })[character]);
}

export function parseStarDictIfo(text) {
  const result = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const equals = line.indexOf("=");
    if (equals > 0) result[line.slice(0, equals).trim()] = line.slice(equals + 1).trim();
  }
  return result;
}

function findEndOfCentralDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = Math.max(0, bytes.length - 22 - 65535);
  for (let offset = bytes.length - 22; offset >= start; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) return offset;
  }
  throw new Error("ZIP 格式錯誤：找不到中央目錄結尾。");
}

export function listZipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const eocd = findEndOfCentralDirectory(bytes);
  const diskNumber = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const entriesOnDisk = view.getUint16(eocd + 8, true);
  const totalEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (diskNumber || centralDisk || entriesOnDisk !== totalEntries) throw new Error("目前不支援分卷 ZIP 檔。");
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw new Error("目前不支援 ZIP64 格式。");
  if (centralOffset + centralSize > arrayBuffer.byteLength) throw new Error("ZIP 中央目錄超出檔案範圍。");

  const entries = new Map();
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > arrayBuffer.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("ZIP 中央目錄記錄 " + (index + 1) + " 損壞。");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd + extraLength + commentLength > arrayBuffer.byteLength) throw new Error("ZIP 檔名資料不完整。");
    if (flags & 1) throw new Error("此 ZIP 使用密碼加密，Lexi 無法讀取。");
    const name = utf8.decode(bytes.subarray(nameStart, nameEnd)).replace(/^\uFEFF/, "");
    entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });
    cursor = nameEnd + extraLength + commentLength;
  }
  return entries;
}

export async function extractZipEntry(arrayBuffer, entry) {
  const view = new DataView(arrayBuffer);
  const offset = entry.localHeaderOffset;
  if (offset + 30 > arrayBuffer.byteLength || view.getUint32(offset, true) !== 0x04034b50) {
    throw new Error("ZIP 本機檔案標頭損壞：" + entry.name);
  }
  const nameLength = view.getUint16(offset + 26, true);
  const extraLength = view.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > arrayBuffer.byteLength) throw new Error("ZIP 檔案內容超出範圍：" + entry.name);
  const compressed = new Blob([arrayBuffer.slice(dataStart, dataEnd)]);
  if (entry.method === 0) {
    if (compressed.size !== entry.uncompressedSize) throw new Error("ZIP 儲存檔案大小不符：" + entry.name);
    return compressed;
  }
  if (entry.method !== 8) throw new Error("不支援 " + entry.name + " 的 ZIP 壓縮方式（" + entry.method + "）。");
  if (typeof DecompressionStream !== "function") throw new Error("此瀏覽器缺少 ZIP 解壓縮功能，請更新 Safari。");
  const result = await new Response(compressed.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
  if (result.size !== entry.uncompressedSize) throw new Error("ZIP 解壓後大小不符：" + entry.name);
  return result;
}

export async function inflateGzipBlob(blob) {
  if (typeof DecompressionStream !== "function") throw new Error("此瀏覽器缺少 GZIP 解壓縮功能，請更新 Safari。");
  try {
    return await new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).blob();
  } catch (error) {
    throw new Error("KOReader 字典資料解壓失敗：" + (error.message || error));
  }
}

function readCString(bytes, start) {
  let end = start;
  while (end < bytes.length && bytes[end] !== 0) end++;
  if (end >= bytes.length) throw new Error("StarDict 索引缺少單字結尾符號。");
  return { value: utf8.decode(bytes.subarray(start, end)), next: end + 1 };
}

export function inspectStarDictIndex(indexBuffer, dictionarySize) {
  const bytes = new Uint8Array(indexBuffer);
  const view = new DataView(indexBuffer);
  let cursor = 0;
  let count = 0;
  let maximumEnd = 0;
  while (cursor < bytes.length) {
    const word = readCString(bytes, cursor);
    cursor = word.next;
    if (!word.value || cursor + 8 > bytes.length) throw new Error("StarDict .idx 索引記錄不完整。");
    const offset = view.getUint32(cursor, false);
    const size = view.getUint32(cursor + 4, false);
    cursor += 8;
    if (offset + size > dictionarySize) throw new Error("StarDict 詞條位置超出資料範圍：" + word.value);
    maximumEnd = Math.max(maximumEnd, offset + size);
    count++;
  }
  return { count, maximumEnd, bytes: bytes.length };
}

export function inspectStarDictSynonyms(synBuffer, indexCount) {
  const bytes = new Uint8Array(synBuffer);
  const view = new DataView(synBuffer);
  let cursor = 0;
  let count = 0;
  let maxTarget = -1;
  while (cursor < bytes.length) {
    const word = readCString(bytes, cursor);
    cursor = word.next;
    if (!word.value || cursor + 4 > bytes.length) throw new Error("StarDict .syn 索引記錄不完整。");
    const target = view.getUint32(cursor, false);
    cursor += 4;
    if (target >= indexCount) throw new Error("StarDict 同義詞索引指向不存在的詞條：" + word.value);
    maxTarget = Math.max(maxTarget, target);
    count++;
  }
  return { count, maxTarget, bytes: bytes.length };
}

export function* parseStarDictIndexBatches(indexBuffer, batchSize = 1000) {
  const bytes = new Uint8Array(indexBuffer);
  const view = new DataView(indexBuffer);
  let cursor = 0;
  let entryIndex = 0;
  while (cursor < bytes.length) {
    const batch = [];
    while (cursor < bytes.length && batch.length < batchSize) {
      const word = readCString(bytes, cursor);
      cursor = word.next;
      const offset = view.getUint32(cursor, false);
      const size = view.getUint32(cursor + 4, false);
      cursor += 8;
      batch.push({ entryIndex, word: word.value, wordKey: word.value.toLocaleLowerCase("en"), offset, size });
      entryIndex++;
    }
    yield batch;
  }
}

export function* parseStarDictSynonymBatches(synBuffer, batchSize = 2000) {
  const bytes = new Uint8Array(synBuffer);
  const view = new DataView(synBuffer);
  let cursor = 0;
  let aliasRow = 0;
  while (cursor < bytes.length) {
    const batch = [];
    while (cursor < bytes.length && batch.length < batchSize) {
      const word = readCString(bytes, cursor);
      cursor = word.next;
      const targetIndex = view.getUint32(cursor, false);
      cursor += 4;
      batch.push({ aliasRow, word: word.value, wordKey: word.value.toLocaleLowerCase("en"), targetIndex });
      aliasRow++;
    }
    yield batch;
  }
}

export async function readKoReaderArchive(file, onProgress = () => {}) {
  const archiveBuffer = await file.arrayBuffer();
  onProgress({ stage: "zip", percent: 8, message: "正在讀取 ZIP 檔案結構…" });
  const entries = listZipEntries(archiveBuffer);
  const find = suffix => [...entries.values()].find(entry => entry.name.endsWith(suffix));
  const required = {
    ifo: find("en-zh.ifo"), idx: find("en-zh.idx"), syn: find("en-zh.syn"),
    dictDz: find("en-zh.dict.dz"), attribution: find("ATTRIBUTION"), license: find("LICENSE"), readme: find("README.txt")
  };
  for (const [key, entry] of Object.entries(required)) {
    if (!entry) throw new Error("這不是 Lexi 支援的 KOReader en-zh 字典：缺少 " + key + " 檔案。");
  }
  const [ifoBlob, idxBlob, synBlob, dictDzBlob, attributionBlob, licenseBlob, readmeBlob] = await Promise.all([
    extractZipEntry(archiveBuffer, required.ifo), extractZipEntry(archiveBuffer, required.idx),
    extractZipEntry(archiveBuffer, required.syn), extractZipEntry(archiveBuffer, required.dictDz),
    extractZipEntry(archiveBuffer, required.attribution), extractZipEntry(archiveBuffer, required.license),
    extractZipEntry(archiveBuffer, required.readme)
  ]);
  onProgress({ stage: "decompress", percent: 28, message: "正在解壓縮約 51 MB 的字典內容…" });
  const dictionaryBlob = await inflateGzipBlob(dictDzBlob);
  const [ifoText, indexBuffer, synBuffer, attribution, license, readme] = await Promise.all([
    ifoBlob.text(), idxBlob.arrayBuffer(), synBlob.arrayBuffer(), attributionBlob.text(), licenseBlob.text(), readmeBlob.text()
  ]);
  const info = parseStarDictIfo(ifoText);
  const indexStats = inspectStarDictIndex(indexBuffer, dictionaryBlob.size);
  const synonymStats = inspectStarDictSynonyms(synBuffer, indexStats.count);
  if (info.wordcount && Number(info.wordcount) !== indexStats.count) throw new Error("字典索引數量不符：IFO " + info.wordcount + "，實際 " + indexStats.count + "。");
  if (info.synwordcount && Number(info.synwordcount) !== synonymStats.count) throw new Error("別名數量不符：IFO " + info.synwordcount + "，實際 " + synonymStats.count + "。");
  onProgress({ stage: "validated", percent: 38, message: "結構驗證完成：" + indexStats.count.toLocaleString() + " 個詞條、" + synonymStats.count.toLocaleString() + " 個別名。" });
  return { info, indexBuffer, synBuffer, dictionaryBlob, attribution, license, readme, indexStats, synonymStats };
}

export function renderKoReaderHtml(rawHtml) {
  const parsed = new DOMParser().parseFromString(String(rawHtml || ""), "text/html");
  let normalizedCount = 0;
  let unresolvedPlusCount = 0;
  const boldGlosses = [];
  const allowed = new Set(["DIV", "SPAN", "BR", "B", "STRONG", "I", "EM", "P", "OL", "UL", "LI"]);
  const walk = (node, insideBold = false) => {
    if (node.nodeType === 3) {
      let value = node.nodeValue || "";
      if (insideBold) {
        value = value.replace(/\+的/g, () => { normalizedCount++; return "的"; })
          .replace(/\+地/g, () => { normalizedCount++; return "地"; });
        if (value.includes("+")) unresolvedPlusCount++;
      }
      return escapeHtml(value);
    }
    if (node.nodeType !== 1) return "";
    const tag = node.tagName;
    if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "SVG", "MATH"].includes(tag)) return "";
    if (tag === "B" || tag === "STRONG") {
      const raw = node.textContent || "";
      const display = raw.replace(/\+的/g, "的").replace(/\+地/g, "地");
      boldGlosses.push({ raw, display, normalizationApplied: raw !== display, hasUnresolvedPlus: display.includes("+") });
    }
    const children = [...node.childNodes].map(child => walk(child, insideBold || tag === "B" || tag === "STRONG")).join("");
    if (!allowed.has(tag)) return children;
    if (tag === "BR") return "<br>";
    return "<" + tag.toLowerCase() + ">" + children + "</" + tag.toLowerCase() + ">";
  };
  const html = [...parsed.body.childNodes].map(node => walk(node)).join("");
  return { html, normalizedCount, unresolvedPlusCount, boldGlosses };
}
