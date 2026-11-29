import assert from "node:assert/strict";
import { gzipSync, deflateRawSync } from "node:zlib";
import {
  inspectStarDictIndex, inspectStarDictSynonyms, listZipEntries,
  parseStarDictIndexBatches, parseStarDictIfo, parseStarDictSynonymBatches,
  readKoReaderArchive
} from "./koreader-importer.js";

const enc = new TextEncoder();
function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, rawValue] of Object.entries(files)) {
    const nameBytes = Buffer.from(enc.encode(name));
    const raw = Buffer.from(rawValue);
    const compressed = deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30 + nameBytes.length + compressed.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);
    compressed.copy(local, 30 + nameBytes.length);
    locals.push(local);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length, 8);
  end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([...locals, centralBuffer, end]);
}

const article = Buffer.from("<div><i>n.</i> <span>1.</span> <b>測試+的</b></div>", "utf8");
const dictDz = gzipSync(article);
const word = Buffer.from(enc.encode("test\0"));
const idx = Buffer.alloc(word.length + 8);
word.copy(idx, 0);
idx.writeUInt32BE(0, word.length);
idx.writeUInt32BE(article.length, word.length + 4);
const alias = Buffer.from(enc.encode("testing\0"));
const syn = Buffer.alloc(alias.length + 4);
alias.copy(syn, 0);
syn.writeUInt32BE(0, alias.length);
const ifo = "version=2.4.2\nbookname=en-zh\nwordcount=1\nsynwordcount=1\n";
const archive = zip({
  "en-zh/en-zh.ifo": ifo,
  "en-zh/en-zh.idx": idx,
  "en-zh/en-zh.syn": syn,
  "en-zh/en-zh.dict.dz": dictDz,
  "en-zh/ATTRIBUTION": "Attribution text",
  "en-zh/LICENSE": "License text",
  "en-zh/README.txt": "Readme text"
});
const loaded = await readKoReaderArchive(archive, () => {});
assert.equal(loaded.info.wordcount, "1");
assert.equal(loaded.info.synwordcount, "1");
assert.equal(loaded.dictionaryBlob.size, article.length);
assert.equal(await loaded.dictionaryBlob.text(), article.toString("utf8"));
assert.equal(loaded.attribution, "Attribution text");
assert.equal(inspectStarDictIndex(loaded.indexBuffer, article.length).count, 1);
assert.equal(inspectStarDictSynonyms(loaded.synBuffer, 1).count, 1);
assert.equal([...parseStarDictIndexBatches(loaded.indexBuffer, 1)][0][0].word, "test");
assert.equal([...parseStarDictSynonymBatches(loaded.synBuffer, 1)][0][0].word, "testing");
assert.deepEqual(parseStarDictIfo("wordcount=2\nbookname=en-zh"), {wordcount:"2",bookname:"en-zh"});
assert.equal(listZipEntries(await archive.arrayBuffer()).size, 7);
assert.throws(() => inspectStarDictIndex(loaded.indexBuffer, 0), /超出資料範圍/);
assert.throws(() => inspectStarDictSynonyms(loaded.synBuffer, 0), /不存在/);
console.log("PASS: ZIP central directory, raw-DEFLATE, nested GZIP, IFO, IDX, SYN, offset/target validation and import batches");
