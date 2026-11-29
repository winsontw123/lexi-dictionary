import {normalizeApiPos,flattenFreeDictionaryPayload} from "./freedictionary-adapter.js";
export function normalizeDefinition(s){return String(s||"").normalize("NFKC").toLowerCase().replace(/&(?:amp|nbsp);/g," ").replace(/[\u2018\u2019\u201c\u201d]/g,"'").replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");}
function tokens(s){return [...new Set(normalizeDefinition(s).split(" ").filter(x=>x.length>2))];}
function weightedSimilarity(a,b,corpus){
 const A=tokens(a),B=tokens(b);if(!A.length||!B.length)return 0;
 const df=new Map();for(const d of corpus)for(const t of tokens(d))df.set(t,(df.get(t)||0)+1);
 const idf=t=>Math.log(1+(corpus.length+1)/((df.get(t)||0)+1));
 const sa=new Set(A),sb=new Set(B),all=new Set([...A,...B]);let inter=0,union=0,wa=0,wb=0;
 for(const t of all){const w=idf(t);union+=w;if(sa.has(t)&&sb.has(t))inter+=w;}
 for(const t of A)wa+=idf(t);for(const t of B)wb+=idf(t);
 return Math.max(union?inter/union:0,0.65*inter/(Math.min(wa,wb)||1));
}
export function matchKoReaderToApi(koSenses,payload){
 const api=flattenFreeDictionaryPayload(payload),corpus=api.map(x=>x.definition);
 return (koSenses||[]).map((ko,koIndex)=>{
  const pos=normalizeApiPos(ko.partOfSpeech||ko.pos),kd=normalizeDefinition(ko.definition);
  const same=api.filter(x=>x.partOfSpeech===pos),exact=same.filter(x=>kd&&normalizeDefinition(x.definition)===kd);
  if(exact.length===1)return{koIndex,status:"exact",confidence:1,apiMatches:exact.map(x=>({entryIndex:x.entryIndex,sensePath:x.sensePath})),reason:"same normalized English definition and POS"};
  if(exact.length>1)return{koIndex,status:"ambiguous-exact",confidence:0,apiMatches:exact.map(x=>({entryIndex:x.entryIndex,sensePath:x.sensePath})),reason:"multiple API senses share exact normalized definition"};
  const ranked=same.map(x=>({entryIndex:x.entryIndex,sensePath:x.sensePath,score:weightedSimilarity(ko.definition,x.definition,corpus),definition:x.definition})).sort((a,b)=>b.score-a.score).slice(0,3);
  return{koIndex,status:"candidate-only",confidence:0,apiMatches:ranked.map(x=>({...x,score:Number(x.score.toFixed(3))})),reason:"similarity is review hint only; never auto-merged"};
 });
}
