// Deployment-specific values must be injected server-side, never committed.
function privateConfig(env) {
  const validFolder = value => typeof value === "string" && /^https:\/\/drive\.google\.com\/drive\/folders\/[\w-]+$/.test(value);
  const connectorId=env?.DRIVE_CONNECTOR_ID, reports=env?.REPORTS_FOLDER_URL;
  if(typeof connectorId!=="string"||!connectorId||!validFolder(reports))throw new AppError("configuration_required","Configure the private Drive connector and reports folder.");
  let folders={};
  if(env.MODEL_FOLDERS_JSON){
    const parsed=JSON.parse(env.MODEL_FOLDERS_JSON);
    for(const [v,url] of Object.entries(parsed))if(/^0\.\d+$/.test(v)&&validFolder(url))folders[v]=url;
  }
  return {connectorId,reports,folders};
}
const N=x=>typeof x==="number"&&Number.isFinite(x), basename=f=>String(f.title||f.name||""), bounded=(x,len=600)=>typeof x==="string"?x.slice(0,len):undefined;
function folderUrl(f){const u=f.url||f.display_url;return typeof u==="string"&&/^https:\/\/drive\.google\.com\/drive\/folders\/[\w-]+(?:\?[^\s]*)?$/.test(u)?u:/^[\w-]+$/.test(f.id||"")?"https://drive.google.com/drive/folders/"+f.id:null}
function fileUrl(f){if(!/^[\w-]+$/.test(f.id||""))return null;return "https://drive.google.com/file/d/"+f.id+"/view"}
function data(r){let x=r?.structuredContent??r?.content;if(Array.isArray(x)){const t=x.find(i=>i.type==="text");if(t)x=JSON.parse(t.text)}if(x?.structuredContent&&Object.keys(x).length<=4)x=x.structuredContent;return x}
class AppError extends Error{constructor(status,message){super(message);this.status=status}}
function projectRow(x,v){const o={version:v};for(const k of ["epoch","loss","accuracy","perplexity","train_loss","targets","train_targets","seconds","factual","both_correct","answer_targets","answer_train_loss"])if(N(x[k]))o[k]=x[k];return o}
function projectTests(t){const out={};for(const [e,x] of Object.entries(t||{}).slice(0,100)){if(!/^\d+$/.test(e)||!x||typeof x!=="object")continue;let obj={counts:{}};for(const k of ["both_correct","original","reverse","same_answer","blank_same_as_original","blank_prefers_original_key","key_in_generation"])if(N(x.counts?.[k]))obj.counts[k]=x.counts[k];if(N(x.good_written))obj.good_written=x.good_written;if(Array.isArray(x.items))obj.items=x.items.slice(0,32).map(i=>({question:bounded(i.question,350),key:bounded(i.key,100),generated:bounded(i.generated,900),original_margin:N(i.original_margin)?i.original_margin:undefined,reverse_margin:N(i.reverse_margin)?i.reverse_margin:undefined,good_written:typeof i.good_written==="boolean"?i.good_written:undefined}));out[e]=obj}return out}
function config(x){if(!x||typeof x!=="object")return {};return Object.fromEntries(["algorithm","lr","batch","parent_version","parent_epoch","epochs","rank","qa_rows","rehearsal_rows","scale"].filter(k=>typeof x[k]==="string"||N(x[k])).map(k=>[k,typeof x[k]==="string"?bounded(x[k],350):x[k]]))}
function report(j){return {start:N(j.start)?j.start:undefined,expansionFirstEpoch:N(j.training?.expansion_first_epoch)?j.training.expansion_first_epoch:undefined,end:N(j.end)?j.end:undefined,best_loss_epoch:N(j.best_loss_epoch)?j.best_loss_epoch:undefined,training_status:bounded(j.training_status,70),possible_overfitting:j.possible_overfitting===true,summary:bounded(j.summary),reason:bounded(j.reason),validation_trend:bounded(j.validation_trend),parent:j.parent?{version:bounded(j.parent.version,20),epoch:N(j.parent.epoch)?j.parent.epoch:undefined}:undefined,training:config(j.training)}}
const asJSON=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
async function snapshot(binding, env, priorRevision="",historyRequest=null){
 const {connectorId:CID,reports:REPORTS,folders:KNOWN}=privateConfig(env);
 if(!binding?.invoke)throw new AppError("binding_unavailable","Google Drive access is unavailable for this request.");
 let hints=null;try{const context=await binding.getContext?.();if(context?.status==="success"){const c=context.connectors?.find(x=>x.connectorId===CID);if(c?.policy==="disabled")throw new AppError("connector_access_disabled","Google Drive is disabled by workspace policy.");hints=c?.tools||null}}catch(e){if(e instanceof AppError)throw e;}
 function action(key){const m=(Array.isArray(hints)?hints:[]).filter(x=>typeof x.actionName==="string"&&(x.actionName===key||x.actionName.endsWith("_"+key)));if(m?.length===1)return m[0].actionName;if(m?.length>1)throw new AppError("tool_not_found","Drive action is ambiguous.");return key}
 async function invoke(key,args){let r;try{r=await binding.invoke(CID,action(key),args)}catch{throw new AppError("upstream_error","Drive did not return a confirmed result. Try again.")};if(r?.status!=="success")throw new AppError(r?.status||"upstream_error",bounded(r?.message,180)||"Drive read failed.");return data(r.result)}
 async function list(url){
  // Sites exposes Drive fetch even when its standalone list_folder action is unavailable.
  // The connector's folder fetch returns a bounded JSON document containing files.
  if(typeof url!=="string"||!/^https:\/\/drive\.google\.com\/drive\/folders\/[\w-]+(?:\?[^\s]*)?$/.test(url))throw new AppError("invalid_request","Invalid Drive folder.");
  const r=await invoke("fetch",{url});let listing=r;
  if(!Array.isArray(listing?.files)&&typeof r?.content==="string"&&r.content.length<=800000){try{listing=JSON.parse(r.content)}catch{}}
  if(!Array.isArray(listing?.files))throw new AppError("tool_error","Google Drive did not return folder contents.");
  const boundedFiles=listing.files.slice(0,100);
  boundedFiles.partial=listing.files.length>=100;
  if(!boundedFiles.partial)return boundedFiles;
  // Optional pagination is used only if the live connector actually advertises the action.
  // Never depend on it for the first page; otherwise clearly label the bounded listing.
  const pages=(Array.isArray(hints)?hints:[]).filter(t=>typeof t.actionName==="string"&&(t.actionName==="list_folder_page"||t.actionName.endsWith("_list_folder_page")));
  if(pages.length!==1)return boundedFiles;
  try{
   const all=new Map();let token=null;
   for(let n=0;n<2;n++){
    const result=await invoke("list_folder_page",{url,page_size:250,...(token?{page_token:token}:{})});
    if(!Array.isArray(result?.files))return boundedFiles;
    for(const f of result.files.slice(0,250)){if(!f.id)return boundedFiles;all.set(f.id,f)}
    token=result.next_page_token||null;
    if(!token){const complete=[...all.values()];complete.partial=result.files.length>250;return complete}
   }
   const limited=[...all.values()];limited.partial=true;return limited;
  }catch(e){if(e.status==="reauthentication_required")throw e;return boundedFiles}
 }
 async function jsonFile(f){if(Number(f.size)>1200000)throw new AppError("tool_error","JSON report exceeds the read limit.");const url=fileUrl(f);if(!url)throw new AppError("tool_error","Invalid report identifier.");const r=await invoke("fetch",{url,download_raw_file:true,include_base64:true});if(r?.b64_string){if(r.b64_string.length>1600010)throw new AppError("tool_error","JSON file exceeds the read limit.");const bytes=Uint8Array.from(atob(r.b64_string),c=>c.charCodeAt(0));return JSON.parse(new TextDecoder().decode(bytes))}if(typeof r?.content==="string"&&r.content&&r.content.length<=1200000)return JSON.parse(r.content);throw new AppError("tool_error","JSON metrics are unavailable.")}
 const errors=[],folders={...KNOWN},groups={};
 let files=await list(REPORTS);
 // Use a separately maintained, visitor-private metadata index only if the live folder is partial.
 // Never claim a complete live listing based on an index; fresh direct metadata takes precedence.
 if(files.partial){
  const indexUrl=env?.REPORT_INDEX_URL;
  const match=typeof indexUrl==="string"&&indexUrl.match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)\/view$/);
  if(match){
   try{
    const j=await jsonFile({id:match[1]});
    if(j?.schema!==1||j.folder!==REPORTS||!Array.isArray(j.files)||j.files.length<1||j.files.length>2000||!Number.isFinite(Date.parse(j.generated_at))||Date.parse(j.generated_at)>Date.now()+300000)throw new Error("invalid private index");
    const merged=new Map();
    for(const f of j.files){
     if(!f||!/^[-\w]+$/.test(f.id||"")||!/^Nietzsche_\d+_E\d+_evaluation\.json$/i.test(f.title||"")||!Number.isFinite(Number(f.size))||Number(f.size)<=0||Number(f.size)>1200000||!Number.isFinite(Date.parse(f.modified_time))||merged.has(f.id))throw new Error("invalid indexed report");
     merged.set(f.id,{id:f.id,title:f.title,size:String(f.size),modified_time:f.modified_time});
    }
    const overlap=files.some(f=>merged.has(f.id));
    if(!overlap)throw new Error("index does not overlap current folder inventory");
    for(const f of files){if(f.id)merged.set(f.id,f)}
    files=[...merged.values()];files.partial=true;
    errors.push("Report listing limited; private history index supplements saved reports as of "+new Date(j.generated_at).toISOString().slice(0,16).replace("T"," ")+" UTC");
   }catch(e){if(e.status==="reauthentication_required")throw e;errors.push("Report folder listing may be incomplete; private history index unavailable")}
  }else errors.push("Report folder listing may be incomplete");
 }
 for(const f of files){const m=basename(f).match(/^Nietzsche_(\d+)_E(\d+)_evaluation\.json$/i);if(m)(groups["0."+Number(m[1])]??=[]).push({file:f,end:Number(m[2])})}
 const historyKey=f=>JSON.stringify([f.id||"",f.modified_time||f.updated_at||"",String(f.size||"")]);
 if(historyRequest){
  const {version,ends}=historyRequest;
  if(!/^0\.\d+$/.test(version)||!Array.isArray(ends)||ends.length<1||ends.length>4||ends.some(e=>!Number.isSafeInteger(e)||e<0))throw new AppError("invalid_request","Choose up to four recorded report epochs.");
  const batches=[];
  for(const end of [...new Set(ends)]){
   const matches=(groups[version]||[]).filter(x=>x.end===end);
   if(matches.length!==1)continue;
   const f=matches[0].file;
   try{
    const j=await jsonFile(f);
    if(String(j.version)!==version||j.end!==end||!Array.isArray(j.rows))continue;
    const rows=j.rows.filter(r=>Number.isSafeInteger(r.epoch)&&r.epoch>=0&&r.epoch<=end).slice(-5000).map(r=>projectRow(r,version));
    const tests={};
    for(const r of rows){
     const t=j.tests?.[String(r.epoch)];if(!t||typeof t!=="object")continue;
     const c={};
     for(const k of ["both_correct","original","reverse"])if(Number.isInteger(t.counts?.[k])&&t.counts[k]>=0&&t.counts[k]<=16)c[k]=t.counts[k];
     const written=Number.isInteger(t.good_written)&&t.good_written>=0&&t.good_written<=16?t.good_written:Array.isArray(t.items)&&t.items.length===16&&t.items.every(i=>typeof i.good_written==="boolean")?t.items.filter(i=>i.good_written).length:undefined;
     tests[String(r.epoch)]={counts:c,...(written===undefined?{}:{good_written:written})};
    }
    batches.push({end,key:historyKey(f),rows,tests,meta:report(j)});
   }catch(e){if(e.status==="reauthentication_required")throw e;}
  }
  return {status:"success",version,batches};
 }
 let search;
 const readyFolder=env?.TRAINER_RESERVATIONS_FOLDER_URL;
 try{search=await invoke("search",{query:"Nietzsche-",item_type:"folder",topn:100});for(const f of search?.results||[]){const match=basename(f).match(/^Nietzsche-(\d{2,})$/i);const url=folderUrl(f);if(match&&url&&!folders["0."+Number(match[1])])folders["0."+Number(match[1])]=url}}catch(e){if(e.status==="reauthentication_required")throw e;errors.push("Version discovery unavailable")}

 const versions=[...new Set([...Object.keys(folders),...Object.keys(groups)])].sort((a,b)=>Number(a.split(".")[1])-Number(b.split(".")[1])).slice(-12);
 // Read folder inventories first. Identical inventories need no repeat report/epoch-file downloads.
 const inventories=new Map();let fi=0;
 await Promise.all(Array.from({length:Math.min(2,versions.length)},async()=>{while(fi<versions.length){const v=versions[fi++];if(folders[v]){try{inventories.set(v,await list(folders[v]))}catch(e){if(e.status==="reauthentication_required")throw e;errors.push(v+" checkpoint folder unavailable")}}}}));
 const fileStamp=f=>[String(f.id||""),basename(f),String(f.modified_time||f.updated_at||""),String(f.size||"")];
 const sortedStamps=items=>items.map(fileStamp).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 // A reservation is evidence of an authorized block, not evidence of a running process.
 let reservationCandidate=null,reservation=null,reservationListingPartial=false;
 if(typeof readyFolder==="string"&&/^https:\/\/drive\.google\.com\/drive\/folders\/[\w-]+$/.test(readyFolder)){
  try{
   const records=await list(readyFolder);
   if(records.partial){reservationListingPartial=true;errors.push("Trainer reservation listing may be incomplete")}
   const lastEnd=v=>Math.max(0,...(groups[v]||[]).map(r=>r.end));
   const activeVersion=lastEnd("0.11")>lastEnd("0.10")?"0.11":"0.10";
   const later=records.map(f=>{
    const legacy=basename(f).match(/^Nietzsche_10_E(\d+)_started\.json$/i);
    const modern=basename(f).match(/^Nietzsche_11_S(\d+)_started\.json$/i);
    return legacy?{file:f,version:"0.10",start:Number(legacy[1])-9,end:Number(legacy[1])}:modern?{file:f,version:"0.11",start:Number(modern[1])}:null;
   }).filter(r=>r&&r.version===activeVersion&&Number.isSafeInteger(r.start)&&(r.version==="0.10"?r.end>lastEnd(r.version):r.start>lastEnd(r.version)));
   if(later.length===1)reservationCandidate=later[0];
   else if(later.length>1)errors.push("Multiple unresolved trainer reservations; active process not confirmed");
  }catch(e){if(e.status==="reauthentication_required")throw e;reservationListingPartial=true;errors.push("Trainer reservation unavailable")}
 }
 const fingerprint=JSON.stringify([reservationCandidate?fileStamp(reservationCandidate.file):null,reservationListingPartial,!!files.partial,sortedStamps(files),versions.map(v=>[v,folders[v]||null,inventories.has(v)?[!!inventories.get(v).partial,sortedStamps(inventories.get(v))]:null]),[...errors].sort()]);
 const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(fingerprint));
 const revision=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
 const initialErrorCount=errors.length;
 if(priorRevision===revision)return {status:"success",unchanged:true,revision,checkedAt:new Date().toISOString(),errors:[...new Set(errors)]};
 if(reservationCandidate){
  try{const {file,end}=reservationCandidate;const j=await jsonFile(file);
   if(j?.version===reservationCandidate.version&&j.start===reservationCandidate.start&&Number.isSafeInteger(j.end)&&typeof j.run==="string"&&j.run.length>0&&(j.version==="0.10"?j.end===end&&j.start===end-9:j.end===j.start+2)){
    reservation={version:j.version,start:j.start,end:j.end,reservedAt:typeof file.modified_time==="string"?file.modified_time:undefined};
   }else errors.push("Trainer reservation could not be verified");
  }catch(e){if(e.status==="reauthentication_required")throw e;errors.push("Trainer reservation could not be read")}
 }
 const models=[];let i=0;
 async function loadVersion(v){const m={version:v,url:folders[v],rows:[],tests:{}};const reports=(groups[v]||[]).sort((a,b)=>b.end-a.end);m.historyReports=reports.map(({file,end})=>({end,key:historyKey(file)}));m.historyListingPartial=!!files.partial;if(reports.length){const f=reports[0].file;try{const j=await jsonFile(f);if(String(j.version)!==v)throw new Error("Report version mismatch");m.report=report(j);m.reportUrl=fileUrl(f);m.reportModified=f.modified_time;m.rows=Array.isArray(j.rows)?j.rows.filter(x=>N(x.epoch)).slice(-150).map(r=>projectRow(r,v)):[];m.tests=projectTests(j.tests)}catch(e){if(e.status==="reauthentication_required")throw e;errors.push(v+" evaluation report unavailable")}}
 if(m.url&&inventories.has(v)){try{const ff=inventories.get(v),weights=ff.filter(f=>/^epoch-\d+\.(npz|pt)$/i.test(basename(f)));m.files=ff.length;m.inventoryPartial=!!ff.partial;m.weights=weights.length;m.latestWeight=weights.map(f=>Number(basename(f).match(/\d+/)[0])).reduce((a,b)=>Math.max(a,b),0);const run=ff.find(f=>basename(f)==="run.json");if(run){try{m.run=config(await jsonFile(run))}catch(e){errors.push(v+" run configuration unavailable")}}
 const rowMap=new Map(m.rows.map(x=>[x.epoch,x]));const mf=ff.filter(f=>/^epoch-\d+\.json$/i.test(basename(f))&&Number(basename(f).match(/\d+/)[0])>(m.report?.end||0)).sort((a,b)=>Number(basename(b).match(/\d+/)[0])-Number(basename(a).match(/\d+/)[0])).slice(0,20);
 // Bounded concurrent reads only for JSON metrics, never model weights.
 for(let k=0;k<mf.length;k+=3){await Promise.all(mf.slice(k,k+3).map(async f=>{try{const j=await jsonFile(f),e=Number(basename(f).match(/\d+/)[0]);if((!j.version||String(j.version)===v)&&j.epoch===e&&N(j.loss)&&N(j.accuracy))rowMap.set(e,projectRow(j,v))}catch{errors.push(v+" epoch metadata unavailable")}}))}m.rows=[...rowMap.values()].sort((a,b)=>a.epoch-b.epoch);
 }catch(e){if(e.status==="reauthentication_required")throw e;errors.push(v+" checkpoint folder unavailable")}}
 models.push(m)}
 await Promise.all(Array.from({length:Math.min(2,versions.length)},async()=>{while(i<versions.length)await loadVersion(versions[i++])}));return {status:"success",checkedAt:new Date().toISOString(),models,reservation,reservationListingPartial,reportFolder:REPORTS,revision:errors.length===initialErrorCount?revision:null,errors:[...new Set(errors)]}
}
async function liveTelemetry(binding,env){
 const {connectorId}=privateConfig(env), url=env?.LIVE_TELEMETRY_URL;
 if(typeof url!=="string"||!/^https:\/\/drive\.google\.com\/file\/d\/[\w-]+\/view$/.test(url))throw new AppError("configuration_required","Live trainer connection is not configured.");
 if(!binding?.invoke)throw new AppError("binding_unavailable","Connect Google Drive to receive live progress.");
 let action="fetch";try{const c=await binding.getContext?.();const actions=c?.connectors?.find(x=>x.connectorId===connectorId)?.tools||[];const a=(Array.isArray(actions)?actions:[]).filter(x=>typeof x.actionName==="string"&&(x.actionName==="fetch"||x.actionName.endsWith("_fetch")));if(a.length===1)action=a[0].actionName;else if(a.length>1)throw new AppError("tool_not_found","Ambiguous Drive fetch.")}catch(e){if(e instanceof AppError)throw e;}
 const r=await binding.invoke(connectorId,action,{url,download_raw_file:true,include_base64:true});
 if(r?.status!=="success")throw new AppError(r?.status||"upstream_error","Unable to fetch live telemetry.");
 const raw=data(r.result);let j;
 if(raw?.b64_string){if(raw.b64_string.length>20000)throw new AppError("invalid_telemetry","Telemetry is too large.");j=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw.b64_string),c=>c.charCodeAt(0))))}
 else if(typeof raw?.content==="string"&&raw.content.length<15000)j=JSON.parse(raw.content);
 if(j?.schema!==1||!/^0\.\d+$/.test(j.version)||!["idle","training","evaluating","saving","awaiting_review","stopped","error"].includes(j.status))throw new AppError("invalid_telemetry","No valid trainer heartbeat.");
 const heartbeat={version:j.version,status:j.status};
 if(typeof j.run_id==="string"&&j.run_id.length>0&&j.run_id.length<=160){
  const key=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(j.run_id));heartbeat.run_key=Array.from(new Uint8Array(key).slice(0,12),n=>n.toString(16).padStart(2,"0")).join("");
 }
 const errorMessages={training_failed:"The training process failed. Check the training task error before restarting.",checkpoint_integrity:"Checkpoint integrity verification failed. Stop and review the checkpoint.",save_failed:"The trainer could not verify its private save. Do not start another run.",connection:"The trainer lost its telemetry connection.",runtime_error:"The trainer reported a runtime error.",interrupted:"Training was interrupted before completion."};
 if(j.status==="stopped"){heartbeat.severity="critical";heartbeat.error_message=errorMessages[j.error_code]||"Training stopped before completing. Check the trainer's error and review the existing reservation before restarting."}
 else if(j.status==="error"){heartbeat.severity=["training_failed","checkpoint_integrity","save_failed"].includes(j.error_code)||j.severity==="critical"?"critical":"error";heartbeat.error_message=errorMessages[j.error_code]||"The trainer reported an error. Check the current run."}
 if(typeof j.updated_at==="string"&&Number.isFinite(Date.parse(j.updated_at)))heartbeat.updated_at=new Date(j.updated_at).toISOString();
 if(j.device==="CPU"||j.device==="GPU")heartbeat.device=j.device;
 for(const k of ["epoch","epoch_start","epoch_end","step","steps","train_loss","steps_per_second","last_saved_epoch","last_evaluated_epoch","elapsed_seconds","cpu_percent","ram_percent"])if(N(j[k])&&j[k]>=0&&(!["cpu_percent","ram_percent"].includes(k)||j[k]<=100))heartbeat[k]=j[k];
 return {status:"success",heartbeat,checkedAt:new Date().toISOString()};
}
const NATIVE_BRIDGE_HTML="<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Nietzsche private data connection</title></head><body><h1>Nietzsche private data connection</h1><p id=\"bridgeState\">Waiting for the authenticated data connection.</p><p>No training records are displayed here. The dashboard remains in Nietzsche OS.</p><script src=\"/native-bridge.js\" defer></script></body></html>";
const NATIVE_BRIDGE_JS="'use strict';\n// Read-only transport. Authentication is still performed by the private Sites\n// host for every request. The optional first-party window avoids relying on\n// third-party iframe cookies; it displays no training data.\n(()=>{\n const origin='https://nietzscheproductions.github.io';\n const embedded=window.parent!==window,peer=embedded?window.parent:window.opener;\n let port=null,paired=false;\n const setText=text=>{const el=typeof document!=='undefined'&&document.getElementById('bridgeState');if(el)el.textContent=text};\n if(!peer){setText('Return to Nietzsche OS and use Connect data window to pair this private service.');return}\n const active=new Set();\n const send=message=>{if(port)port.postMessage(message);else peer.postMessage(message,origin)};\n const ready=()=>send({type:'nietzsche-monitor-ready',protocol:1,pairSupported:true});\n function fail(id,message,connect=false){send({type:'nietzsche-monitor-result',id,ok:false,status:connect?401:502,data:{status:connect?'reauthentication_required':'upstream_error',message,connect}})}\n async function handle(m){\n  if(!m||typeof m!=='object')return;\n  if(m.type==='nietzsche-monitor-hello'){ready();return}\n  if(m.type!=='nietzsche-monitor-request'||typeof m.id!=='string'||!/^[-\\w]{1,100}$/.test(m.id))return;\n  if(!embedded&&!paired)return;\n  const id=m.id,path=m.path;\n  if(!['/api/live','/api/snapshot','/api/history'].includes(path)){fail(id,'Invalid monitor request.');return}\n  if(active.has(path)){fail(id,'That monitor read is already in progress.');return}\n  let body={};\n  if(path==='/api/history'){\n   const q=m.body;\n   if(!q||typeof q.version!=='string'||!/^0\\.\\d{1,5}$/.test(q.version)||!Array.isArray(q.ends)||q.ends.length<1||q.ends.length>4||q.ends.some(e=>!Number.isSafeInteger(e)||e<0)){fail(id,'Invalid history selection.');return}\n   body={version:q.version,ends:[...new Set(q.ends)]};\n  }\n  const headers={'Content-Type':'application/json'};\n  if(path==='/api/snapshot'&&typeof m.revision==='string'&&/^[0-9a-f]{64}$/.test(m.revision))headers['X-Snapshot-Revision']=m.revision;\n  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),27000);active.add(path);\n  try{\n   const response=await fetch(path,{method:'POST',headers,body:JSON.stringify(body),credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal});\n   if(response.status===401||response.status===403){fail(id,'Sign in to the private monitor, then reconnect inside Nietzsche OS.',true);return}\n   const text=await response.text();if(text.length>2400000)throw Error('Result exceeds limit');\n   const data=JSON.parse(text);if(!data||typeof data!=='object'||typeof data.status!=='string')throw Error('Invalid result');\n   send({type:'nietzsche-monitor-result',id,ok:response.ok,status:response.status,data});\n  }catch{fail(id,'Private monitor data could not be refreshed.')}finally{clearTimeout(timer);active.delete(path)}\n }\n window.addEventListener('message',event=>{\n  if(event.origin!==origin||event.source!==peer||!event.data||typeof event.data!=='object')return;\n  if(event.data.type==='nietzsche-monitor-pair'&&!embedded&&!paired&&event.ports?.length===1){\n    port=event.ports[0];paired=true;port.onmessage=e=>handle(e.data);port.start?.();\n    // After secure pairing, the connection window cannot navigate the OS opener.\n    try{window.opener=null}catch{}\n    setText('Private connection established. Keep this window open and return to the Training Monitor in Nietzsche OS.');ready();return;\n  }\n  if(embedded||(!paired&&event.data.type==='nietzsche-monitor-hello'))return handle(event.data);\n });\n setText(embedded?'Private data connection ready.':'Waiting for the Training Monitor to pair. Keep this window open.');\n ready();\n})();\n";
async function handler(request,env,ctx){const u=new URL(request.url);if(request.method==="GET"&&["/native-bridge","/native-bridge.js"].includes(u.pathname)){return new Response(u.pathname==="/native-bridge"?NATIVE_BRIDGE_HTML:NATIVE_BRIDGE_JS,{headers:{"Content-Type":u.pathname==="/native-bridge"?"text/html; charset=utf-8":"text/javascript; charset=utf-8","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors https://nietzscheproductions.github.io"}})}if(request.method==="GET"){let content,mime;if(u.pathname==="/"){content=HTML;mime="text/html; charset=utf-8"}else if(u.pathname==="/style.css"){content=CSS;mime="text/css; charset=utf-8"}else if(u.pathname==="/app.js"){content=JS;mime="text/javascript; charset=utf-8"}else return new Response("Not found",{status:404});return new Response(content,{headers:{"Content-Type":mime,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'"}})}
 if(!["/api/snapshot","/api/live","/api/history"].includes(u.pathname)||request.method!=="POST")return asJSON({status:"invalid_request",message:"Not found."},404);
 if(request.headers.get("origin")!==u.origin)return asJSON({status:"invalid_request",message:"Same-origin requests only."},403);
 try{if(u.pathname==="/api/history"){
  let req;try{req=await request.json()}catch{return asJSON({status:"invalid_request",message:"Invalid history request."},400)}
  if(!req||typeof req.version!=="string"||!/^0\.\d+$/.test(req.version)||!Array.isArray(req.ends)||req.ends.length<1||req.ends.length>4||req.ends.some(x=>!Number.isSafeInteger(x)||x<0))return asJSON({status:"invalid_request",message:"Invalid report selection."},400);
  return asJSON(await snapshot(ctx?.props?.CONNECTORS,env,"",req));
 }return asJSON(u.pathname==="/api/live"?await liveTelemetry(ctx?.props?.CONNECTORS,env):await snapshot(ctx?.props?.CONNECTORS,env,/^[0-9a-f]{64}$/.test(request.headers.get("X-Snapshot-Revision")||"")?request.headers.get("X-Snapshot-Revision"):""))}catch(e){return asJSON({status:e.status||"upstream_error",message:bounded(e.message,220)||"Could not refresh.",connect:e.status==="reauthentication_required"},e.status==="reauthentication_required"?401:502)}}
export default {fetch:handler};
