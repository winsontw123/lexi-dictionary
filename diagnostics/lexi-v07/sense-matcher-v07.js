import { normalizeApiPos, flattenFreeDictionaryPayload } from "./freedictionary-adapter.js";
export function normalizeDefinition(value) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .replace(/&(?:amp|nbsp);/g, " ")
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function tokens(value) {
  return [...new Set(normalizeDefinition(value).split(" ").filter(token => token.length > 2))];
}
function weightedSimilarity(left, right, corpus) {
  const a=tokens(left), b=tokens(right);
  if(!a.length||!b.length)return 0;
  const df=new Map();
  for(const definition of corpus)for(const token of tokens(definition))df.set(token,(df.get(token)||0)+1);
  const idf=token=>Math.log(1+(corpus.length+1)/((df.get(token)||0)+1));
  const sa=new Set(a), sb=new Set(b), all=new Set([...a,...b]);
  let intersection=0, union=0, wa=0, wb=0;
  for(const token of all){const weight=idf(token);union+=weight;if(sa.has(token)&&sb.has(token))intersection+=weight;}
  for(const token of a)wa+=idf(token);
  for(const token of b)wb+=idf(token);
  return Math.max(union?intersection/union:0,0.65*intersection/(Math.min(wa,wb)||1));
}
/**
 * Exact normalized English definition + POS is the only automatic link.
 * Similarity is review-only. Missing source definitions do not produce
 * candidate suggestions because there is no evidence to compare.
 */
export function matchKoReaderToApi(koSenses,payload) {
  const api=flattenFreeDictionaryPayload(payload);
  const apiWithDefinitions=api.filter(item=>normalizeDefinition(item.definition));
  const corpus=apiWithDefinitions.map(item=>item.definition);
  return (koSenses||[]).map((koSense,koIndex)=>{
    const pos=normalizeApiPos(koSense?.partOfSpeech||koSense?.pos);
    const koDefinition=normalizeDefinition(koSense?.definition);
    if(!koDefinition)return {koIndex,status:"no-ko-definition",confidence:0,apiMatches:[],reason:"KOReader sense has no English definition; no evidence is available for matching"};
    const samePos=apiWithDefinitions.filter(item=>item.partOfSpeech===pos);
    if(!samePos.length)return {koIndex,status:"no-pos-match",confidence:0,apiMatches:[],reason:"No API senses with a definition share this part of speech"};
    const exact=samePos.filter(item=>normalizeDefinition(item.definition)===koDefinition);
    if(exact.length===1)return {koIndex,status:"exact",confidence:1,apiMatches:exact.map(item=>({entryIndex:item.entryIndex,sensePath:item.sensePath})),reason:"same normalized English definition and part of speech"};
    if(exact.length>1)return {koIndex,status:"ambiguous-exact",confidence:0,apiMatches:exact.map(item=>({entryIndex:item.entryIndex,sensePath:item.sensePath})),reason:"multiple API senses share the same normalized definition and part of speech"};
    const ranked=samePos.map(item=>({entryIndex:item.entryIndex,sensePath:item.sensePath,score:weightedSimilarity(koSense.definition,item.definition,corpus),definition:item.definition}))
      .filter(item=>item.score>0).sort((a,b)=>b.score-a.score).slice(0,3);
    if(!ranked.length)return {koIndex,status:"no-meaningful-candidate",confidence:0,apiMatches:[],reason:"No shared definition terms were found"};
    return {koIndex,status:"candidate-only",confidence:0,apiMatches:ranked.map(item=>({...item,score:Number(item.score.toFixed(3))})),reason:"lexical similarity is a review hint only; never auto-merged"};
  });
}
