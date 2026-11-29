export const DEFAULT_WORDS=["abandon","approach","benefit","issue","matter","charge","figure","current","subject","account","significant","establish","indicate","assume","obtain","adequate","despite","maintain","occur","particular"];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function captureDictionaryWords(words=DEFAULT_WORDS,{fetchImpl=globalThis.fetch,delayMs=1100,maxRetries=2,onProgress=()=>{}}={}){
 if(typeof fetchImpl!=="function")throw Error("Fetch API unavailable");
 const results=[];
 for(let i=0;i<words.length;i++){
  const word=String(words[i]).trim().toLowerCase();let response=null,payload=null,error=null;
  for(let attempt=0;attempt<=maxRetries;attempt++){
   try{
    response=await fetchImpl(`https://freedictionaryapi.com/api/v1/entries/en/${encodeURIComponent(word)}?translations=true`,{headers:{Accept:"application/json"}});
    if((response.status===429||response.status>=500)&&attempt<maxRetries){await sleep(1500*(attempt+1));continue;}
    break;
   }catch(e){error=String(e?.message||e);if(attempt<maxRetries)await sleep(800*(attempt+1));}
  }
  if(response)try{payload=await response.json()}catch(e){error=`Invalid JSON: ${String(e?.message||e)}`;}
  const validPayload=!!payload&&typeof payload==="object"&&Array.isArray(payload.entries);
  if(payload&&!validPayload&&!error)error="Invalid API response: expected an object with an entries array";
  results.push({requestedWord:word,httpStatus:response?.status??null,ok:!!response?.ok&&validPayload&&!error,capturedAt:new Date().toISOString(),payload,error});
  onProgress({completed:i+1,total:words.length,word,status:response?.status??"network-error"});
  if(i<words.length-1)await sleep(delayMs);
 }
 return {schemaVersion:"lexi-fda-capture-1",provider:"freedictionaryapi.com",endpoint:"https://freedictionaryapi.com/api/v1/entries/en/{word}?translations=true",capturedAt:new Date().toISOString(),requestedWords:words,results};
}
