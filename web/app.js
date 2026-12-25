"use strict";
let reportFolder = null;
const $=s=>document.getElementById(s), esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])), num=x=>typeof x==="number"&&Number.isFinite(x), fmt=(v,n=3)=>num(v)?v.toFixed(n):"—", pct=v=>num(v)?(v*100).toFixed(2)+"%":"—", int=v=>num(v)?v.toLocaleString():"—", pair=v=>num(v)?v+"/16":"—";
const safeUrl=u=>typeof u==="string"&&/^https:\/\/drive\.google\.com\/(?:drive\/folders\/|file\/d\/)[\w-]+(?:\/view(?:\?[^\s]*)?)?$/.test(u)?u:null;
let models=new Map(), selected=null,epoch=null,followLatest=true,versionPinned=false,inflight=false,lastSync=null,errors=[];
const vnum=v=>Number(String(v).split(".")[1]), sortVersions=(a,b)=>vnum(a)-vnum(b);
function chooseDefaultVersion(all,heartbeat,reservation,now=Date.now()){
 const versions=[...all.keys()].sort(sortVersions);
 const hasSaved=v=>all.has(v)&&Array.isArray(all.get(v).rows)&&all.get(v).rows.length>0;
 const active=heartbeat&&["training","evaluating","saving","awaiting_review"].includes(heartbeat.status)&&Number.isFinite(Date.parse(heartbeat.updated_at))&&now-Date.parse(heartbeat.updated_at)<=22000&&now-Date.parse(heartbeat.updated_at)>=-5000;
 if(active&&hasSaved(heartbeat.version))return heartbeat.version;
 if(reservation&&hasSaved(reservation.version))return reservation.version;
 return versions.filter(v=>hasSaved(v)&&num(all.get(v).latestWeight)&&all.get(v).latestWeight>0).at(-1)??versions.filter(hasSaved).at(-1)??versions.at(-1)??null;
}
function latestEpochSelection(rows,current,follow){
 const latest=rows.reduce((max,r)=>num(r.epoch)&&(max===null||r.epoch>max)?r.epoch:max,null);
 if(follow||current===null||!rows.some(r=>r.epoch===current))return {epoch:latest,follow:true};
 return {epoch:current,follow:false};
}
function selectDefaultModel(){
 if(versionPinned&&models.has(selected))return false;
 versionPinned=false;
 const next=chooseDefaultVersion(models,liveRecord,liveReservation);
 if(next===selected)return false;
 selected=next;epoch=null;followLatest=true;return true;
}
function testFor(m,e){return m?.tests?.[String(e)]||null}
function counts(m,r){const t=testFor(m,r?.epoch);return {paired:t?.counts?.both_correct??r?.both_correct,written:t?.good_written??(Array.isArray(t?.items)&&t.items.some(i=>typeof i.good_written==="boolean")?t.items.filter(i=>i.good_written===true).length:undefined),original:t?.counts?.original,reverse:t?.counts?.reverse}}
const thresholds={accuracy_min:.6,loss_max:2,perplexity_max:7.4,both_correct:16,good_written:16};
function metricsFor(m,r){const c=counts(m,r);return [{label:"Validation accuracy",value:r?.accuracy,display:pct(r?.accuracy),target:"≥ 60%",pass:num(r?.accuracy)&&r.accuracy>=.6,progress:(r?.accuracy||0)/.6},{label:"Validation loss",value:r?.loss,display:fmt(r?.loss),target:"≤ 2.0",pass:num(r?.loss)&&r.loss<=2,progress:num(r?.loss)&&r.loss>0?2/r.loss:0},{label:"Perplexity",value:r?.perplexity,display:fmt(r?.perplexity,2),target:"≤ 7.4",pass:num(r?.perplexity)&&r.perplexity<=7.4,progress:num(r?.perplexity)&&r.perplexity>0?7.4/r.perplexity:0},{label:"Paired answers",value:c.paired,display:pair(c.paired),target:"16/16",pass:c.paired===16,progress:(c.paired||0)/16},{label:"Good written answers",value:c.written,display:pair(c.written),target:"16/16",pass:c.written===16,progress:(c.written||0)/16}]}
function best(m){return m.rows.filter(r=>num(r.loss)).reduce((a,r)=>!a||r.loss<a.loss?r:a,null)}
function status(m){return m.report?.training_status?.replaceAll("_"," ")|| (m.rows.length&&m.report?.end>=m.rows.at(-1).epoch?"Evaluation saved":m.latestWeight?"Checkpoint saved; evaluation pending":"Waiting for results")}
function detail(label,value){return '<div><dt>'+esc(label)+'</dt><dd>'+esc(value??"—")+'</dd></div>'}
async function pool(items,limit,fn){let i=0;const workers=Array.from({length:Math.min(limit,items.length)},async()=>{while(i<items.length){const x=items[i++];try{await fn(x)}catch(e){errors.push(name(x)||String(x)+": "+e.message)}}});await Promise.all(workers)}
const REFRESH_MS=5000;let snapshotRevision=null,liveReservation=null,liveReservationListingPartial=false;
async function refresh(force=false){if(inflight)return;inflight=true;$("refresh").disabled=true;$("connection").className="state";$("connection").innerHTML="<i></i> Syncing";try{
 const res=await fetch("/api/snapshot",{method:"POST",headers:{"Content-Type":"application/json",...(!force&&snapshotRevision?{"X-Snapshot-Revision":snapshotRevision}:{})},body:"{}"});
 const data=await res.json();
 if(!res.ok||data.status!=="success"){let err=new Error(data.message||"Drive unavailable.");err.connect=data.connect;throw err}
 snapshotRevision=typeof data.revision==="string"?data.revision:null;
 if(!data.unchanged){liveReservation=data.reservation||null;liveReservationListingPartial=data.reservationListingPartial===true;}
 for(const m of data.models||[]){let old=models.get(m.version);if(!m.rows?.length&&old?.rows?.length){m.rows=old.rows;m.tests=old.tests;m.report=old.report;m.reportUrl=old.reportUrl;m.reportModified=old.reportModified;}if(m.historyListingPartial&&old?.historyReports){const seen=new Set((m.historyReports||[]).map(r=>r.end));m.historyReports=[...(m.historyReports||[]),...old.historyReports.filter(r=>!seen.has(r.end)&&chartHistoryCache.has(r.key))].sort((a,b)=>b.end-a.end)}models.set(m.version,m)}
 reportFolder=data.reportFolder||reportFolder; errors=data.errors||[];lastSync=new Date(data.checkedAt);$("lastSync").textContent=lastSync.toLocaleString();
 const switched=selectDefaultModel();if(!data.unchanged||switched)render();else advanceChartHistory();
 $("connection").className=errors.length?"state error":"state live";$("connection").innerHTML="<i></i> "+(errors.length?"Partial sync":"Drive connected");
 $("notice").className="notice "+(errors.length?"warning":"good");$("notice").textContent=errors.length?"Some sources could not be refreshed. Available records are shown; missing or older data is not estimated. "+errors.slice(0,3).join(" / "):"Showing latest saved reports and checkpoint metrics. Live trainer activity appears separately above.";
 }catch(e){$("connection").className="state error";$("connection").innerHTML="<i></i> Sync unavailable";$("notice").className="notice warning";$("notice").textContent="Unable to refresh Google Drive. "+(lastSync?"Previously loaded results are stale. ":"")+e.message;if(e.connect){const a=document.createElement("a");a.href="/signin-with-chatgpt?return_to=/";a.target="_top";a.textContent=" Connect Google Drive";$("notice").append(a)}render()}finally{inflight=false;$("refresh").disabled=false}}
function selectVersion(v){if(!models.has(v))return;selected=v;versionPinned=true;epoch=null;followLatest=true;render()}
function selectEpoch(e){const value=Number(e);if(!models.get(selected)?.rows?.some(r=>r.epoch===value))return;epoch=value;followLatest=false;versionPinned=true;render()}
function chart(target,rows,series,options={}){const el=$(target),points=rows.filter(r=>series.some(s=>num(r[s.key])));if(!points.length){el.innerHTML='<div class="empty">No saved metrics for this version yet.</div>';return}const vals=points.flatMap(r=>series.filter(s=>num(r[s.key])).map(s=>r[s.key]));if(num(options.target))vals.push(options.target);let min=Math.min(...vals),max=Math.max(...vals);if(min===max){min-=.1;max+=.1}const pad=(max-min)*.12;min=Math.max(0,min-pad);max+=pad;const left=53,right=574,top=19,bottom=216,e0=0,e1=Math.max(1,options.latestEpoch||0,points.at(-1).epoch);const X=e=>e1===e0?(left+right)/2:left+(e-e0)/(e1-e0)*(right-left),Y=v=>bottom-(v-min)/(max-min)*(bottom-top);let svg='<svg viewBox="0 0 610 '+(series.length>2?282:260)+'" role="img" aria-label="'+esc(target)+'">';for(let i=0;i<5;i++){let v=min+(max-min)*i/4,y=Y(v);svg+='<line x1="'+left+'" x2="'+right+'" y1="'+y+'" y2="'+y+'" stroke="#28364b" stroke-dasharray="3 4"/><text x="43" y="'+(y+4)+'" fill="#92a2b8" font-size="12" text-anchor="end">'+esc(options.percentage?pct(v):fmt(v,2))+'</text>'}const ticks=[...new Set(Array.from({length:7},(_,i)=>Math.round(e1*i/6)))];for(const e of ticks){svg+='<text x="'+X(e)+'" y="237" fill="#92a2b8" font-size="12" text-anchor="middle">'+e+'</text>'}

 if(num(options.target))svg+='<line x1="'+left+'" x2="'+right+'" y1="'+Y(options.target)+'" y2="'+Y(options.target)+'" stroke="#f0bd6b" stroke-dasharray="6 4"/><text x="'+right+'" y="'+(Y(options.target)-6)+'" fill="#f0bd6b" font-size="11" text-anchor="end">Target</text>';
 for(const [i,s] of series.entries()){const p=points.filter(r=>num(r[s.key]));if(!p.length)continue;let segment=[];const draw=()=>{if(segment.length>1)svg+='<polyline fill="none" stroke="'+s.color+'" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="'+segment.map(r=>X(r.epoch)+","+Y(r[s.key])).join(" ")+'"/>';segment=[]};for(const r of p){if(segment.length&&r.epoch!==segment.at(-1).epoch+1)draw();segment.push(r)}draw();for(const r of p){svg+='<circle cx="'+X(r.epoch)+'" cy="'+Y(r[s.key])+'" r="'+(r.epoch===epoch?5:2.5)+'" fill="'+s.color+'"><title>Epoch '+r.epoch+': '+esc(options.percentage?pct(r[s.key]):fmt(r[s.key]))+'</title></circle>'}svg+='<circle cx="'+(left+(i%2)*250)+'" cy="'+(254+Math.floor(i/2)*18)+'" r="4" fill="'+s.color+'"/><text x="'+(left+10+(i%2)*250)+'" y="'+(258+Math.floor(i/2)*18)+'" fill="#a5b6cb" font-size="11">'+esc(s.label)+'</text>'}svg+='</svg>';el.innerHTML=svg}


// Historical reports are loaded in small batches and retained in this browser tab.
const chartHistoryCache=new Map(),historyTestsCache=new Map(),historyMetaCache=new Map();let fullTimeline=true;let historyBusy=false,historyRetryAt=0;
function allChartRows(m,cache=chartHistoryCache){
 const map=new Map();
 for(const r of [...(m?.historyReports||[])].reverse()){
  for(const p of cache.get(r.key)||[])if(Number.isSafeInteger(p.epoch)&&p.epoch>=0)map.set(p.epoch,p);
 }
 for(const r of m?.rows||[])if(Number.isSafeInteger(r.epoch)&&r.epoch>=0)map.set(r.epoch,r);
 return [...map.values()].sort((a,b)=>a.epoch-b.epoch);
}
function missingHistory(m,cache=chartHistoryCache){
 return (m?.historyReports||[]).filter(r=>!cache.has(r.key)).sort((a,b)=>a.end-b.end);
}
function seedHistory(m){
 const latest=m?.historyReports?.find(r=>r.end===m.report?.end);
 if(latest&&!chartHistoryCache.has(latest.key)){
  const rows=(m.rows||[]).filter(r=>r.epoch<=latest.end);
  if(rows.some(r=>r.epoch===latest.end)){chartHistoryCache.set(latest.key,rows);historyTestsCache.set(latest.key,m.tests||{});historyMetaCache.set(latest.key,m.report||{});}
 }
}
function timelineModels(){
 const m=models.get(selected);
 const a=models.get("0.10"),b=models.get("0.11");
 // The experimental 0.11 folder used restarting epoch numbering. Only merge
 // chronology when saved 0.11 records have global epoch numbers beyond E260.
 const continuation=!!a?.rows?.length&&b?.rows?.some(r=>r.epoch>260);
 return {models:continuation&&fullTimeline&&["0.10","0.11"].includes(selected)?[a,b]:m?[m]:[],showControl:continuation&&["0.10","0.11"].includes(selected)};
}
function timelineRows(items){
 const combined=new Map();
 for(const m of items)for(const r of allChartRows(m)){
  if(m.version==="0.11"&&r.epoch<=260)continue; // pre-upgrade experimental epochs are not part of the global chronology
  const row=combined.get(r.epoch)||{epoch:r.epoch};
  for(const k of ["loss","train_loss","accuracy"])if(num(r[k]))row[k+"_"+m.version]=r[k];
  combined.set(r.epoch,row);
 }
 return [...combined.values()].sort((a,b)=>a.epoch-b.epoch);
}
function renderHistoryCharts(){
 const {models:scope,showControl}=timelineModels();
 $("timelineControl").hidden=!showControl;$("fullTimeline").checked=fullTimeline;
 for(const m of scope)seedHistory(m);
 const multi=scope.length>1,m=scope[0];
 const single=allChartRows(m),rows=multi?timelineRows(scope):single,last=rows.at(-1)?.epoch??0,remaining=scope.reduce((n,v)=>n+missingHistory(v).length,0);
 const colors=[["#42dbbc","#79a7ff"],["#f0bd6b","#c99aff"]];
 const loss=multi?scope.flatMap((v,i)=>[{key:"loss_"+v.version,color:colors[i][0],label:"v"+v.version+" validation"},{key:"train_loss_"+v.version,color:colors[i][1],label:"v"+v.version+" training"}]):[{key:"loss",color:"#42dbbc",label:"Validation loss"},{key:"train_loss",color:"#79a7ff",label:"Training loss"}];
 const accuracy=multi?scope.map((v,i)=>({key:"accuracy_"+v.version,color:colors[i][0],label:"Nietzsche "+v.version})): [{key:"accuracy",color:"#42dbbc",label:"Validation accuracy"}];
 chart("lossChart",rows,loss,{target:2,latestEpoch:last});chart("accuracyChart",rows,accuracy,{target:.6,percentage:true,latestEpoch:last});
 const first=rows[0]?.epoch,missing=rows.length?last-first+1-rows.length:0;
 let note=multi?" · separate series by version":" · selected version only";
 if(multi){
  const b=scope[1],meta=[...(b.historyReports||[])].sort((x,y)=>x.end-y.end).map(r=>historyMetaCache.get(r.key)).filter(Boolean);
  const start=meta.find(r=>r.parent?.version==="0.10"&&num(r.parent.epoch)&&num(r.start));
  if(start)note+=" · v0.11 starts E"+start.start+" from v0.10 E"+start.parent.epoch+" (not the latest epoch)";
  const expansion=meta.find(r=>num(r.expansionFirstEpoch))?.expansionFirstEpoch;if(num(expansion))note+=" · reasoning/conversation material added E"+expansion;
 }
 $("chartHistoryInfo").textContent=rows.length?"Epoch 0–"+last+" · "+rows.length+" recorded epochs"+(first>0?(first===1?" · no epoch 0 measurement":" · first loaded record E"+first):"")+note+(remaining?" · loading "+remaining+" older reports":"")+(missing>0?" · "+missing+" missing epochs within loaded range":"")+(scope.some(v=>v.historyListingPartial)?" · report inventory may be incomplete":"")+(Date.now()<historyRetryAt&&remaining?" · retrying unavailable reports shortly":""):"Waiting for saved training metrics.";
}
async function advanceChartHistory(){
 if(historyBusy||document.hidden||Date.now()<historyRetryAt)return;
 const wanted=[...new Set([...timelineModels().models.map(m=>m.version),selected,comparisonState.a,comparisonState.b])].map(v=>models.get(v)).filter(Boolean);
 for(const m of wanted)seedHistory(m);
 const m=wanted.find(n=>missingHistory(n).length);
 const pending=missingHistory(m).slice(0,4);
 if(!m||!pending.length)return;
 historyBusy=true;let failed=false;
 try{
  const q=await fetch("/api/history",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({version:m.version,ends:pending.map(r=>r.end)})});
  const j=await q.json();if(!q.ok||j.status!=="success"||j.version!==m.version)throw Error("History unavailable");
  for(const result of j.batches||[]){
   if(pending.some(r=>r.end===result.end&&r.key===result.key)&&Array.isArray(result.rows)&&result.rows.length){chartHistoryCache.set(result.key,result.rows);historyTestsCache.set(result.key,result.tests||{});historyMetaCache.set(result.key,result.meta||{});}
  }
  failed=pending.some(r=>!chartHistoryCache.has(r.key));
 }catch{failed=true}finally{
  historyBusy=false;if(failed)historyRetryAt=Date.now()+30000;
  renderHistoryCharts();renderComparison();
  if(!failed&&!document.hidden)setTimeout(advanceChartHistory,100);
 }
}

// Checkpoint comparison is independent of the active model, checkpoint, and live telemetry.
let comparisonState={a:null,b:null,epochA:"latest",epochB:"latest"};
function comparisonModel(m){
 if(!m)return null;
 seedHistory(m);
 const tests={};
 for(const r of [...(m.historyReports||[])].reverse())Object.assign(tests,historyTestsCache.get(r.key)||{});
 Object.assign(tests,m.tests||{});
 return {...m,rows:allChartRows(m),tests};
}
function comparisonDefaults(all,active){
 const available=[...all.keys()].sort(sortVersions).filter(v=>all.get(v)?.rows?.some(r=>num(r.epoch)));
 const b=available.includes(active)?active:available.at(-1)??null;
 const a=available.filter(v=>sortVersions(v,b)<0).at(-1)??available.find(v=>v!==b)??b;
 return {a,b,epochA:a===b?"best":"latest",epochB:"latest"};
}
function comparisonRow(m,choice){
 const rows=(m?.rows||[]).filter(r=>num(r.epoch));
 if(choice==="best")return best({rows})??null;
 if(choice==="latest")return rows.reduce((a,r)=>!a||r.epoch>a.epoch?r:a,null);
 return rows.find(r=>String(r.epoch)===String(choice))??null;
}
function comparisonMeasurements(a,ra,b,rb){
 const ca=counts(a,ra),cb=counts(b,rb);
 const fields=[
 ["Validation accuracy",ra?.accuracy,rb?.accuracy,pct,d=>(d*100).toFixed(2)+" pp","higher"],
 ["Validation loss",ra?.loss,rb?.loss,v=>fmt(v),d=>d.toFixed(3),"lower"],
 ["Perplexity",ra?.perplexity,rb?.perplexity,v=>fmt(v,2),d=>d.toFixed(2),"lower"],
 ["Paired answers",ca.paired,cb.paired,pair,d=>String(d),"higher"],
 ["Good written answers",ca.written,cb.written,pair,d=>String(d),"higher"],
 ["Training loss",ra?.train_loss,rb?.train_loss,v=>fmt(v),d=>d.toFixed(3),"lower"],
 ["Validation tokens",ra?.targets,rb?.targets,int,d=>d.toLocaleString(),"context"],
 ["Training tokens",ra?.train_targets,rb?.train_targets,int,d=>d.toLocaleString(),"context"],
 ];
 return fields.map(([label,x,y,display,deltaFormat,direction])=>{
  const comparable=num(x)&&num(y),d=comparable?y-x:null;
  // Deltas are raw measurements, never a cross-dataset winner classification.
  const magnitude=comparable?deltaFormat(Math.abs(d)):"";
  return {label,a:display(x),b:display(y),delta:comparable?(d>0?"+":d<0?"−":"")+magnitude:"—",direction};
 });
}
function renderComparison(){
 const versions=[...models.keys()].sort(sortVersions).filter(v=>models.get(v)?.rows?.some(r=>num(r.epoch)));
 if(!versions.length){
  for(const key of ["compareVersionA","compareVersionB","compareEpochA","compareEpochB","swapComparison","resetComparison"])$(key).disabled=true;
  $("compareSummary").textContent="No saved checkpoint metrics available yet.";return;
 }
 const defaults=comparisonDefaults(models,selected);
 if(!versions.includes(comparisonState.a)){comparisonState.a=defaults.a;comparisonState.epochA=defaults.epochA;}
 if(!versions.includes(comparisonState.b)){comparisonState.b=defaults.b;comparisonState.epochB=defaults.epochB;}
 const option=(value,label,current)=>'<option value="'+esc(value)+'"'+(String(value)===String(current)?' selected':'')+'>'+esc(label)+'</option>';
 for(const side of ["A","B"]){
  const vk=side.toLowerCase(),ek="epoch"+side,v=comparisonState[vk],m=comparisonModel(models.get(v));
  const vSelect=$("compareVersion"+side),eSelect=$("compareEpoch"+side);
  vSelect.disabled=false;vSelect.innerHTML=versions.map(n=>option(n,"Nietzsche "+n,v)).join("");
  const latest=comparisonRow(m,"latest"),bestRow=comparisonRow(m,"best");
  const unavailable=!comparisonRow(m,comparisonState[ek])&&comparisonState[ek]!=="latest"&&comparisonState[ek]!=="best";
  eSelect.disabled=false;eSelect.innerHTML=option("latest","Latest saved · E"+latest.epoch,comparisonState[ek])+(bestRow?option("best",(missingHistory(models.get(v)).length?"Best loaded loss · E":"Best validation loss · E")+bestRow.epoch,comparisonState[ek]):"")+(unavailable?option(comparisonState[ek],"Epoch "+comparisonState[ek]+" · unavailable",comparisonState[ek]):"")+[...m.rows].filter(r=>num(r.epoch)).sort((a,b)=>b.epoch-a.epoch).map(r=>option(r.epoch,"Epoch "+r.epoch,comparisonState[ek])).join("");
 }
 const a=comparisonModel(models.get(comparisonState.a)),b=comparisonModel(models.get(comparisonState.b)),ra=comparisonRow(a,comparisonState.epochA),rb=comparisonRow(b,comparisonState.epochB);
 $("swapComparison").disabled=false;$("resetComparison").disabled=false;
 $("compareHeaderA").textContent="Nietzsche "+a.version+" · E"+(ra?.epoch??"—");
 $("compareHeaderB").textContent="Nietzsche "+b.version+" · E"+(rb?.epoch??"—");
 $("compareSummary").textContent=ra&&rb?"Nietzsche "+a.version+" E"+ra.epoch+" vs Nietzsche "+b.version+" E"+rb.epoch+(a.version===b.version&&ra.epoch===rb.epoch?" · same checkpoint":""):"Choose two saved checkpoints.";
 const remaining=[...new Set([comparisonState.a,comparisonState.b])].reduce((n,v)=>n+missingHistory(models.get(v)).length,0);if(remaining)$("compareSummary").textContent+=" · Loading older checkpoints ("+remaining+" reports remaining).";
 $("comparisonMetrics").innerHTML=comparisonMeasurements(a,ra,b,rb).map(r=>'<tr><th scope="row">'+esc(r.label)+(r.direction==="context"?"":'<small class="metricDirection">'+esc(r.direction==="higher"?"Higher is better":"Lower is better")+'</small>')+'</th><td>'+esc(r.a)+'</td><td>'+esc(r.b)+'</td><td class="comparisonDelta">'+esc(r.delta)+'</td></tr>').join("");
 $("compareCaution").textContent=(a.version===b.version?"Within-version changes are descriptive; confirm the validation dataset and scoring remained unchanged.":"Cross-version changes are descriptive, not a controlled benchmark. Validation datasets and scoring may differ; an identical held-out test is needed for a fair ranking.")+(num(ra?.targets)&&num(rb?.targets)&&ra.targets!==rb.targets?" These checkpoints report different validation-token counts.":"")+" A dash means the measurement is not available.";
}
function bindComparison(){
 for(const side of ["A","B"]){
  $("compareVersion"+side).onchange=e=>{comparisonState[side.toLowerCase()]=e.target.value;comparisonState["epoch"+side]="latest";renderComparison();advanceChartHistory()};
  $("compareEpoch"+side).onchange=e=>{comparisonState["epoch"+side]=e.target.value;renderComparison()};
 }
 $("swapComparison").onclick=()=>{const {a,b,epochA,epochB}=comparisonState;comparisonState={a:b,b:a,epochA:epochB,epochB:epochA};renderComparison()};
 $("resetComparison").onclick=()=>{comparisonState=comparisonDefaults(models,selected);renderComparison()};
}

function render(){const versions=[...models.keys()].sort(sortVersions);$("versions").innerHTML=versions.map(v=>'<button data-version="'+esc(v)+'" class="'+(v===selected?"active":"")+'">Nietzsche '+esc(v)+'</button>').join("");for(const b of $("versions").querySelectorAll("button"))b.onclick=()=>selectVersion(b.dataset.version);
 const m=models.get(selected)||{version:selected,rows:[],tests:{}};const rows=m.rows||[];const resolved=latestEpochSelection(rows,epoch,followLatest);epoch=resolved.epoch;followLatest=resolved.follow;$("followLatest").checked=followLatest;$("followLatest").disabled=!rows.length;$("followState").textContent=followLatest?"Following latest saved checkpoint":"Pinned to epoch "+epoch;$("followModel").hidden=!versionPinned;$("modelFollowState").textContent=versionPinned?"Model selected manually":"Following active saved model";const r=rows.find(r=>r.epoch===epoch)||null;const b=best(m);
 $("modelTitle").textContent=selected?"Nietzsche "+selected:"Nietzsche";$("modelNote").textContent=status(m)+(m.latestWeight?(m.inventoryPartial?" · latest observed weight E":" · latest saved weight E")+m.latestWeight:"");
 $("epochSelect").disabled=!rows.length;$("epochSelect").innerHTML=rows.length?rows.map(p=>'<option value="'+p.epoch+'" '+(p.epoch===epoch?"selected":"")+' >Epoch '+p.epoch+(p.epoch===b?.epoch?" · best loss":"")+'</option>').reverse().join(""):'<option>No saved metrics</option>';
 const mm=metricsFor(m,r),passed=mm.filter(x=>x.pass).length,measured=mm.filter(x=>num(x.value)).length;$("metrics").innerHTML=mm.map(x=>'<article class="metric '+(x.pass?"pass":"")+'"><p class="label">'+esc(x.label)+'</p><strong>'+esc(x.display)+'</strong><p class="hint">Target '+esc(x.target)+'</p></article>').join("");
 $("gateBadge").className="tag "+(passed===5?"good":measured?"warn":"");$("gateBadge").textContent=measured?passed+"/5 targets passed":"Not evaluated";$("gate").innerHTML=mm.map(x=>'<div class="gate-row"><span>'+esc(x.label)+'</span><strong>'+esc(x.display)+' / '+esc(x.target)+'</strong><div class="bar"><b class="'+(x.pass?"ok":"")+'" style="width:'+Math.round(Math.max(0,Math.min(1,x.progress))*100)+'%"></b></div></div>').join("");
 renderHistoryCharts();
 const cfg=m.run||m.report?.training||{};const c=counts(m,r);$("details").innerHTML=[detail("Saved metric epochs",int(rows.length)),detail("Weight files in Drive",(m.inventoryPartial?"At least ":"")+int(m.weights)),detail("Best validation epoch",b?"E"+b.epoch:"—"),detail("Training loss",fmt(r?.train_loss)),detail("Validation tokens",int(r?.targets)),detail("Training tokens",int(r?.train_targets)),detail("Epoch duration",num(r?.seconds)?fmt(r.seconds,1)+" s":"—"),detail("Factual answers",pair(r?.factual)),detail("Original / reverse",pair(c.original)+" · "+pair(c.reverse)),detail("Training algorithm",cfg.algorithm||"—"),detail("Learning rate",cfg.lr??"—"),detail("Batch size",cfg.batch??"—"),detail("Parent",cfg.parent_version?"v"+cfg.parent_version+" E"+cfg.parent_epoch:m.report?.parent?.version?"v"+m.report.parent.version+" E"+m.report.parent.epoch:"—"),detail("Report updated",m.reportModified?new Date(m.reportModified).toLocaleString():"—")].join("");
 $("runNote").textContent=[m.report?.possible_overfitting?"Overfitting flagged.":null,m.report?.summary,m.report?.reason,m.report?.validation_trend].filter(Boolean).join(" ")||"No saved review yet. Metrics appear once the trainer writes JSON to Google Drive.";if(m.inventoryPartial)$("runNote").textContent+=" Folder listing is bounded; observed checkpoint counts may be incomplete. The evaluation report is shown independently.";
 renderComparison();advanceChartHistory();
 $("compareBody").innerHTML=versions.map(v=>{const n=models.get(v),p=best(n),c=counts(n,p);return '<tr data-model="'+esc(v)+'" tabindex="0" class="'+(v===selected?"selected":"")+'"><td>Nietzsche '+esc(v)+'</td><td>'+esc(p?.epoch??"—")+'</td><td>'+fmt(p?.loss)+'</td><td>'+pct(p?.accuracy)+'</td><td>'+fmt(p?.perplexity,2)+'</td><td>'+pair(c.paired)+'</td><td>'+pair(c.written)+'</td><td>'+esc(status(n))+'</td></tr>'}).join("")||'<tr><td colspan="8">Waiting for Drive connection.</td></tr>';for(const a of $("compareBody").querySelectorAll("tr[data-model]")){a.onclick=()=>selectVersion(a.dataset.model);a.onkeydown=e=>{if(e.key==="Enter")selectVersion(a.dataset.model)}}
 $("epochBody").innerHTML=[...rows].reverse().map(p=>{const c=counts(m,p);return '<tr data-epoch="'+p.epoch+'" tabindex="0" class="'+(p.epoch===epoch?"selected":"")+'"><td>E'+p.epoch+(p.epoch===b?.epoch?" · best":"")+'</td><td>'+fmt(p.train_loss)+'</td><td>'+fmt(p.loss)+'</td><td>'+pct(p.accuracy)+'</td><td>'+fmt(p.perplexity,2)+'</td><td>'+pair(c.paired)+'</td><td>'+pair(c.written)+'</td><td>'+ (num(p.seconds)?fmt(p.seconds,1)+" s":"—")+'</td></tr>'}).join("")||'<tr><td colspan="8">No saved epoch metrics available.</td></tr>';for(const a of $("epochBody").querySelectorAll("tr[data-epoch]")){a.onclick=()=>selectEpoch(a.dataset.epoch);a.onkeydown=e=>{if(e.key==="Enter")selectEpoch(a.dataset.epoch)}}
 const t=testFor(m,epoch);$("testLabel").textContent=t?"Epoch "+epoch:"No test recorded";$("tests").innerHTML=Array.isArray(t?.items)?t.items.map(i=>'<div class="answer"><strong>'+esc(i.question||"Question")+'</strong><p>Expected: '+esc(i.key||"—")+' · response: '+esc(i.generated||"—")+'</p><span class="badge">Original margin '+fmt(i.original_margin)+' · Reverse margin '+fmt(i.reverse_margin)+' · Written: <b class="'+(i.good_written===true?"yes":i.good_written===false?"no":"")+'">'+(i.good_written===true?"Pass":i.good_written===false?"Fail":"Not scored")+'</b></span></div>').join(""):'<div class="empty">No detailed question evaluation saved for this checkpoint.</div>';
 $("sourceLinks").innerHTML=[m.reportUrl?['Evaluation report',m.reportUrl]:null,m.url?['Checkpoint folder',m.url]:null,reportFolder?['All evaluation reports',reportFolder]:null].filter(Boolean).map(([label,url])=>safeUrl(url)?'<a target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">'+esc(label)+'</a>':"").join(" · ");
}
$("refresh").onclick=()=>{refresh(true);pollLive()};$("epochSelect").onchange=e=>selectEpoch(e.target.value);$("followLatest").onchange=e=>{followLatest=e.target.checked;if(!followLatest)versionPinned=true;render()};$("followModel").onclick=()=>{versionPinned=false;followLatest=true;epoch=null;selectDefaultModel();render()};$("fullTimeline").onchange=e=>{fullTimeline=e.target.checked;renderHistoryCharts();advanceChartHistory()};bindComparison();render();refresh();setInterval(()=>{if(!document.hidden)refresh()},REFRESH_MS);document.addEventListener("visibilitychange",()=>{if(!document.hidden&&(!lastSync||Date.now()-lastSync>=REFRESH_MS))refresh()});

let liveRecord=null, liveBusy=false, liveError=null;
 let stepObservation=null,observedStepRate=null;
 function observeStepRate(x){
  if(!x?.run_key||!num(x.epoch)||!num(x.step)||!num(x.steps)||x.step<0||x.step>x.steps){stepObservation=null;observedStepRate=null;return}
  const time=Date.parse(x.updated_at);if(!Number.isFinite(time))return;
  const key=x.run_key+":"+x.epoch;
  if(!stepObservation||stepObservation.key!==key||x.step<stepObservation.step){stepObservation={key,step:x.step,time};observedStepRate=num(x.steps_per_second)?x.steps_per_second:null;return}
  if(num(x.steps_per_second))observedStepRate=x.steps_per_second;
  else if(x.status==="training"&&x.step>stepObservation.step&&time>stepObservation.time)observedStepRate=(x.step-stepObservation.step)/((time-stepObservation.time)/1000);
  if(x.step>stepObservation.step&&time>stepObservation.time)stepObservation={key,step:x.step,time};
 }

const liveLabels={idle:"Waiting for trainer",training:"Training",evaluating:"Evaluating",saving:"Saving for review",awaiting_review:"Awaiting review",stopped:"Stopped"};
function classifyLive(x,connectionError,now=Date.now(),reservation=null){
 const age=x?.updated_at?(now-Date.parse(x.updated_at))/1000:null;
 const active=!!x&&["training","evaluating","saving"].includes(x.status);
 const fresh=age!==null&&Number.isFinite(age)&&age>=-5&&age<=22;
 // Keep a confirmed critical stop visible even if the next poll fails.
 if(x?.status==="stopped"||x?.severity==="critical")return {severity:"critical",message:x.error_message||"Training stopped before completing. Check the trainer's error and review the existing reservation before restarting.",age,active,fresh};
 const reserved=reservation&&Number.isInteger(reservation.start)&&Number.isInteger(reservation.end)&&reservation.end>=reservation.start&&reservation.start>0;
 const matchingHeartbeat=x&&(!reservation?.version||x.version===reservation.version)&&x.epoch_start===reservation?.start&&(x.epoch_end===reservation?.end||(reservation?.version==="0.11"&&num(x.epoch_end)&&x.epoch_end>=reservation.start&&x.epoch_end<=reservation.end))&&fresh;
 const reserveNotice=reserved?"Training block E"+reservation.start+"–E"+reservation.end+" is reserved, but an active process is not independently confirmed. ":"";
 if(connectionError)return {severity:"error",message:reserveNotice+"Live telemetry unavailable: "+connectionError,age,active,fresh};
 if(reserved&&!matchingHeartbeat&&(!x||x.status==="idle"||active))return {severity:"error",message:reserveNotice+"No fresh heartbeat from this block. Live step, loss and resource usage are unavailable; check the existing trainer, not a second run.",age,active,fresh};
 if(x?.status==="error"||x?.severity==="error")return {severity:"error",message:x.error_message||"The trainer reported an error. Check the current run.",age,active,fresh};
 if(active&&!fresh)return {severity:"error",message:"Heartbeat lost. No fresh trainer data has arrived within 22 seconds. Check the automatic trainer or its connection.",age,active,fresh};
 return {severity:"normal",message:"",age,active,fresh};
}
function paintLive(){
 const x=liveRecord,{severity,message,age,active,fresh}=classifyLive(x,liveError,Date.now(),liveReservation);
 const error=severity!=="normal",critical=severity==="critical";
 $("livePanel").classList.toggle("liveError",error);
 $("livePanel").classList.toggle("liveCritical",critical);
 document.body.classList.toggle("criticalMode",critical);
 $("criticalBanner").hidden=!critical;
 $("criticalBanner").textContent=critical?"CRITICAL TRAINER ERROR — "+message:"";
 $("liveBadge").className="tag "+(error?"error":active&&fresh?"good":"");
 $("liveBadge").textContent=critical?"CRITICAL ERROR":error?"ERROR":!x?"Waiting for heartbeat":x.status==="idle"&&x.updated_at?(liveReservationListingPartial&&!fresh?"Reservation status unknown":"Between training blocks"):liveLabels[x.status]||"Unknown";
 $("liveProgress").hidden=error;
 $("liveStats").hidden=error;
 $("liveUpdated").hidden=error;
 if(error){
  $("liveDetail").textContent=message;
  $("liveStats").replaceChildren();
  $("liveBar").style.width="0%";
  $("liveUpdated").textContent="";
  return;
 }
 $("liveDetail").textContent=!x||x.status==="idle"?(x?.updated_at?(liveReservationListingPartial&&!fresh?"Last heartbeat reported idle, but the reservation listing is incomplete. Current trainer status is not confirmed.":"Between training blocks. Last reported trainer measurements are below."):"Waiting for the automatic trainer to publish its first heartbeat. No second training session is needed."):"Nietzsche "+x.version+" · "+(x.device||"Device not reported")+" · "+(liveLabels[x.status]||"Unknown");
 const progress=x&&num(x.step)&&num(x.steps)&&x.steps>0?100*Math.min(1,x.step/x.steps):0;
 $("liveBar").style.width=progress.toFixed(1)+"%";$("liveProgress").setAttribute("aria-label","Current epoch progress "+progress.toFixed(0)+" percent");
 const rate=num(x?.steps_per_second)?x.steps_per_second:observedStepRate;
 const savedModel=typeof models!=="undefined"&&x?models.get(x.version):null;
 const savedEpoch=num(x?.last_saved_epoch)?x.last_saved_epoch:savedModel?.latestWeight;
 const scoredEpoch=num(x?.last_evaluated_epoch)?x.last_evaluated_epoch:savedModel?.report?.end;
 const fields=x?[["Epoch",num(x.epoch)?x.epoch+" / "+(x.epoch_end??"—"):"Waiting for run"],["Step",num(x.step)?int(x.step)+" / "+int(x.steps):"Waiting for steps"],["Mean training loss",num(x.train_loss)?fmt(x.train_loss,4):"Not reported"],["Observed steps/sec",num(rate)?fmt(rate,2):x.status==="training"?"Collecting samples":"Not reported"],["CPU usage",num(x.cpu_percent)?fmt(x.cpu_percent,1)+"%":"Not reported"],["RAM usage",num(x.ram_percent)?fmt(x.ram_percent,1)+"%":"Not reported"],["Elapsed",num(x.elapsed_seconds)?Math.floor(x.elapsed_seconds/60)+"m "+Math.floor(x.elapsed_seconds%60)+"s":"Not reported"],[num(x.last_saved_epoch)?"Last saved epoch":"Last observed saved epoch",num(savedEpoch)?int(savedEpoch):"Not reported"],[num(x.last_evaluated_epoch)?"Last scored epoch":"Last verified report epoch",num(scoredEpoch)?int(scoredEpoch):"Awaiting evaluation"]]:[];
 $("liveStats").innerHTML=fields.map(([k,v])=>'<div><span>'+esc(k)+'</span><strong>'+esc(v)+'</strong></div>').join("");
 $("liveUpdated").textContent=age===null?"No heartbeat yet · checks every 5 seconds":'Last heartbeat '+Math.max(0,Math.floor(age))+'s ago · actual trainer measurements, not validation results';
}
async function pollLive(){
 if(liveBusy||document.hidden)return;liveBusy=true;
 try{const r=await fetch("/api/live",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
 const j=await r.json();if(!r.ok||j.status!=="success")throw Error(j.message||"Live telemetry unavailable.");liveRecord=j.heartbeat;observeStepRate(liveRecord);liveError=null;if(selectDefaultModel())render();
 }catch(e){liveError=e.message||"No connection";}finally{liveBusy=false;paintLive()}
}
pollLive();setInterval(pollLive,REFRESH_MS);setInterval(paintLive,1000);document.addEventListener("visibilitychange",()=>{if(!document.hidden)pollLive()});
