import fs from "node:fs";
import { extractUsableForms, flattenFreeDictionaryPayload } from "./freedictionary-adapter.js";
import { matchKoReaderToApi } from "./sense-matcher-v07.js";
const [capturePath,koPath]=process.argv.slice(2);
if(!capturePath||!koPath){console.error("Usage: node --experimental-default-type=module analyze-live-capture.mjs <capture.json> <ko-senses.json>");process.exit(2);}
const capture=JSON.parse(fs.readFileSync(capturePath,"utf8"));
const ko=JSON.parse(fs.readFileSync(koPath,"utf8"));
const totals={requests:capture.results?.length||0,validResponses:0,entries:0,senses:0,examples:0,ipa:0,rawForms:0,usableForms:0,mandarinTranslations:0,cantoneseTranslations:0};
const matching={exact:0,candidateOnly:0,noKoDefinition:0,noPosMatch:0,noMeaningfulCandidate:0,ambiguousExact:0};
for(const response of capture.results||[]){
 const payload=response.payload;
 if(response.ok&&payload&&Array.isArray(payload.entries))totals.validResponses++;
 const flat=flattenFreeDictionaryPayload(payload),entries=payload?.entries||[];
 totals.entries+=entries.filter(e=>!e?.language?.code||e.language.code==="en").length;
 totals.senses+=flat.length;
 for(const entry of entries){
  if(entry?.language?.code&&entry.language.code!=="en")continue;
  totals.ipa+=(entry.pronunciations||[]).filter(p=>p.type==="ipa").length;
  totals.rawForms+=(entry.forms||[]).length;
  totals.usableForms+=extractUsableForms(entry.forms).length;
 }
 for(const sense of flat){
  totals.examples+=sense.examples.length;
  totals.mandarinTranslations+=sense.mandarinTranslations.length;
  totals.cantoneseTranslations+=sense.cantoneseTranslations.length;
 }
 const matches=matchKoReaderToApi(ko[response.requestedWord]?.senses||[],payload);
 for(const match of matches){
  if(match.status==="exact")matching.exact++;
  else if(match.status==="candidate-only")matching.candidateOnly++;
  else if(match.status==="no-ko-definition")matching.noKoDefinition++;
  else if(match.status==="no-pos-match")matching.noPosMatch++;
  else if(match.status==="no-meaningful-candidate")matching.noMeaningfulCandidate++;
  else if(match.status==="ambiguous-exact")matching.ambiguousExact++;
 }
}
console.log(JSON.stringify({totals,matching},null,2));
