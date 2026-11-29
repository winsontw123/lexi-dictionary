const POS = {
  n: "noun", noun: "noun", v: "verb", verb: "verb",
  adj: "adjective", adjective: "adjective", adv: "adverb", adverb: "adverb",
  prep: "preposition", preposition: "preposition", pron: "pronoun", pronoun: "pronoun",
  conj: "conjunction", conjunction: "conjunction", interj: "interjection", interjection: "interjection",
  det: "determiner", determiner: "determiner"
};
const CHINESE_CODES = new Set(["cmn", "yue", "zh", "zh-hans", "zh-cn", "zh-sg", "zh-hant", "zh-tw", "zh-hk", "zh-mo"]);
export function normalizeApiPos(value) {
  const pos = String(value || "").toLowerCase().trim().replace(/\.$/, "");
  return POS[pos] || pos;
}
export function extractUsableForms(forms) {
  return (Array.isArray(forms) ? forms : [])
    .filter(form => {
      const word = String(form?.word || "").trim();
      const tags = new Set((form?.tags || []).map(tag => String(tag).toLowerCase()));
      return !!word && word !== "-" && !tags.has("table-tags") && !tags.has("inflection-template");
    })
    .map(form => ({ ...form, word: String(form.word).trim(), tags: Array.isArray(form.tags) ? form.tags : [] }));
}
export function classifyChineseTranslation(translation) {
  const language = translation?.language || {};
  const code = String(language.code || "").toLowerCase();
  if (!CHINESE_CODES.has(code)) return null;
  let family = "chinese-unspecified";
  let script = "unspecified";
  if (code === "cmn") family = "mandarin";
  else if (code === "yue") family = "cantonese";
  else if (["zh-hans", "zh-cn", "zh-sg"].includes(code)) script = "simplified";
  else if (["zh-hant", "zh-tw", "zh-hk", "zh-mo"].includes(code)) script = "traditional";
  return { ...translation, languageCode: code, languageName: language.name || "Chinese", languageFamily: family, script };
}
/**
 * Flatten English entries and nested subsenses without discarding source data.
 * Use mandarinTranslations for Mandarin; keep Cantonese separate.
 * Never infer Traditional/Simplified script from cmn.
 */
export function flattenFreeDictionaryPayload(payload) {
  const output = [];
  for (const [entryIndex, entry] of (payload?.entries || []).entries()) {
    if (entry?.language?.code && String(entry.language.code).toLowerCase() !== "en") continue;
    const partOfSpeech = normalizeApiPos(entry?.partOfSpeech);
    const walk = (senses, parentPath = []) => {
      for (const [senseIndex, sense] of (senses || []).entries()) {
        const sensePath = [...parentPath, senseIndex];
        const chineseTranslations = (sense?.translations || []).map(classifyChineseTranslation).filter(Boolean);
        const mandarinTranslations = chineseTranslations.filter(x => x.languageFamily === "mandarin");
        const cantoneseTranslations = chineseTranslations.filter(x => x.languageFamily === "cantonese");
        const unspecifiedChineseTranslations = chineseTranslations.filter(x => x.languageFamily === "chinese-unspecified");
        output.push({
          provider: "freedictionaryapi",
          headword: payload?.word || "",
          source: payload?.source ?? null,
          entryIndex,
          sensePath,
          partOfSpeech,
          definition: typeof sense?.definition === "string" ? sense.definition : "",
          examples: Array.isArray(sense?.examples) ? sense.examples : [],
          tags: Array.isArray(sense?.tags) ? sense.tags : [],
          pronunciations: Array.isArray(entry?.pronunciations) ? entry.pronunciations : [],
          ipaPronunciations: (entry?.pronunciations || []).filter(item => String(item?.type || "").toLowerCase() === "ipa"),
          forms: extractUsableForms(entry?.forms),
          translations: chineseTranslations,
          chineseTranslations,
          mandarinTranslations,
          cantoneseTranslations,
          unspecifiedChineseTranslations,
          rawSense: sense
        });
        walk(sense?.subsenses, sensePath);
      }
    };
    walk(entry?.senses);
  }
  return output;
}
