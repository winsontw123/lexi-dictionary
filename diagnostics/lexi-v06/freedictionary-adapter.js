const POS={n:"noun",noun:"noun",v:"verb",verb:"verb",adj:"adjective",adjective:"adjective",adv:"adverb",adverb:"adverb",prep:"preposition",preposition:"preposition",pron:"pronoun",pronoun:"pronoun",conj:"conjunction",conjunction:"conjunction",interj:"interjection",interjection:"interjection",det:"determiner",determiner:"determiner"};
export function normalizeApiPos(v){const p=String(v||"").toLowerCase().trim().replace(/\.$/,"");return POS[p]||p;}
export function flattenFreeDictionaryPayload(payload){
 const out=[];
 for(const [entryIndex,entry] of (payload?.entries||[]).entries()){
  if(entry?.language?.code&&entry.language.code!=="en")continue;
  const pos=normalizeApiPos(entry?.partOfSpeech);
  const walk=(senses,path=[])=>{for(const [index,sense] of (senses||[]).entries()){
   const sensePath=[...path,index];
   const translations=(sense.translations||[]).filter(t=>["zh","zh-hant","zh-tw"].includes(t?.language?.code?.toLowerCase()));
   out.push({provider:"freedictionaryapi",source:payload?.source??null,entryIndex,sensePath,partOfSpeech:pos,definition:typeof sense.definition==="string"?sense.definition:"",examples:Array.isArray(sense.examples)?sense.examples:[],tags:Array.isArray(sense.tags)?sense.tags:[],translations,rawSense:sense});
   walk(sense.subsenses,sensePath);
  }};
  walk(entry?.senses);
 }
 return out;
}
