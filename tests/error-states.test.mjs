import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import worker from "../dist/server/index.mjs";
const app=await readFile(new URL("../web/app.js",import.meta.url),"utf8");
const css=await readFile(new URL("../web/style.css",import.meta.url),"utf8");
const html=await readFile(new URL("../web/index.html",import.meta.url),"utf8");
function setup(){
 const el=()=>({hidden:false,textContent:"",innerHTML:"",style:{},className:"",classList:{items:new Set(),toggle(name,on){on?this.items.add(name):this.items.delete(name)},contains(name){return this.items.has(name)}},setAttribute(){},replaceChildren(){this.innerHTML=""}});
 const elements=new Map();const get=id=>{if(!elements.has(id))elements.set(id,el());return elements.get(id)};
 const context=vm.createContext({liveReservation:null,$:get,document:{body:el()},Date,num:x=>typeof x==="number"&&Number.isFinite(x),fmt:(x,n=3)=>typeof x==="number"?x.toFixed(n):"—",int:x=>typeof x==="number"?String(x):"—",esc:x=>String(x)});
 vm.runInContext(app.slice(app.indexOf("let liveRecord="),app.indexOf("async function pollLive()")),context);
 return {get,context,paint:(record,error)=>vm.runInContext("liveRecord="+JSON.stringify(record)+";liveError="+JSON.stringify(error)+";paintLive()",context)};
}
const running={status:"training",version:"0.10",updated_at:new Date().toISOString(),epoch:21,step:40,steps:120,train_loss:2.4};
test("ordinary error hides all live measurements and only reddens telemetry",()=>{
 const x=setup();x.paint(running,"Network unavailable");
 assert.equal(x.get("livePanel").classList.contains("liveError"),true);
 assert.equal(x.context.document.body.classList.contains("criticalMode"),false);
 assert.equal(x.get("liveProgress").hidden,true);assert.equal(x.get("liveStats").hidden,true);assert.equal(x.get("liveUpdated").hidden,true);assert.equal(x.get("liveStats").innerHTML,"");assert.match(x.get("liveDetail").textContent,/Network unavailable/);
});
test("critical trainer stop reddens the whole page, persisting through a failed poll, and recovers after a healthy heartbeat",()=>{
 const x=setup();x.paint({...running,status:"stopped"},"Network unavailable");
 assert.equal(x.context.document.body.classList.contains("criticalMode"),true);assert.equal(x.get("criticalBanner").hidden,false);assert.match(x.get("liveDetail").textContent,/Training stopped/);assert.equal(x.get("liveStats").hidden,true);
 x.paint(running,null);assert.equal(x.context.document.body.classList.contains("criticalMode"),false);assert.equal(x.get("criticalBanner").hidden,true);assert.equal(x.get("liveStats").hidden,false);assert.match(x.get("liveStats").innerHTML,/2.4000/);
});
test("stale heartbeat is local error, idle is normal",()=>{
 const x=setup();x.paint({...running,updated_at:"2025-01-01T00:00:00Z"},null);assert.equal(x.get("livePanel").classList.contains("liveError"),true);assert.match(x.get("liveDetail").textContent,/Heartbeat lost/);assert.equal(x.context.document.body.classList.contains("criticalMode"),false);
 x.paint({status:"idle",version:"0.10"},null);assert.equal(x.get("livePanel").classList.contains("liveError"),false);
});
test("HTML and CSS implement visible critical and error-only states",()=>{
 assert.match(html,/id="criticalBanner"/);assert.match(html,/id="livePanel"/);assert.match(css,/\[hidden\]\{display:none!important\}/);assert.match(css,/body\.criticalMode\{/);assert.match(css,/\.livepanel\.liveError\{/);
});
test("worker projects confirmed stopped/critical and normal errors safely",async()=>{
 const env={DRIVE_CONNECTOR_ID:"fixture",REPORTS_FOLDER_URL:"https://drive.google.com/drive/folders/example",LIVE_TELEMETRY_URL:"https://drive.google.com/file/d/example/view"};
 for(const [status,error_code,expected] of [["stopped","training_failed","critical"],["error","checkpoint_integrity","critical"],["error","connection","error"]]){
  const blob={schema:1,version:"0.10",status,error_code,raw_secret:"do-not-return"};
  const binding={invoke:async()=>({status:"success",result:{structuredContent:{b64_string:Buffer.from(JSON.stringify(blob)).toString("base64")}}})};
  const r=await worker.fetch(new Request("https://example.invalid/api/live",{method:"POST",headers:{origin:"https://example.invalid"}}),env,{props:{CONNECTORS:binding}});
  const j=await r.json();assert.equal(r.status,200);assert.equal(j.heartbeat.severity,expected);assert.ok(j.heartbeat.error_message);assert.equal(j.heartbeat.raw_secret,undefined);
 }
});
test("saved data and telemetry use five-second timers and avoid overlapping or hidden-tab refreshes",()=>{
 assert.match(html,/Refreshes every 5 seconds while open/);
 assert.match(app,/const REFRESH_MS=5000/);
 assert.match(app,/async function refresh\(force=false\)\{if\(inflight\)return/);
 assert.match(app,/setInterval\(\(\)=>\{if\(!document.hidden\)refresh\(\)\},REFRESH_MS\)/);
 assert.match(app,/setInterval\(pollLive,REFRESH_MS\)/);
 assert.match(app,/if\(liveBusy\|\|document.hidden\)return/);
});
test("a reserved block without a matching heartbeat shows a local error and never invents live metrics",()=>{
 const x=setup();x.context.liveReservation={start:11,end:20};
 x.paint({status:"idle",version:"0.10"},null);
 assert.equal(x.get("livePanel").classList.contains("liveError"),true);
 assert.equal(x.get("liveStats").hidden,true);
 assert.equal(x.context.document.body.classList.contains("criticalMode"),false);
 assert.match(x.get("liveDetail").textContent,/E11–E20 is reserved/);
 x.paint({...running,epoch_start:11,epoch_end:20},null);
 assert.equal(x.get("liveStats").hidden,false);
});
test("speed uses two real samples from the same run and epoch; missing CPU/RAM are explicit",()=>{
 const x=setup();
 const a={...running,run_key:"run-a",step:1,steps:111,updated_at:new Date(Date.now()-5000).toISOString()};
 const b={...a,step:41,updated_at:new Date(Date.parse(a.updated_at)+5000).toISOString()};
 vm.runInContext("observeStepRate("+JSON.stringify(a)+");observeStepRate("+JSON.stringify(b)+")",x.context);
 x.paint(b,null);assert.match(x.get("liveStats").innerHTML,/8\.00/);assert.match(x.get("liveStats").innerHTML,/CPU usage<\/span><strong>Not reported/);assert.match(x.get("liveStats").innerHTML,/RAM usage<\/span><strong>Not reported/);
 const next={...b,epoch:b.epoch+1,step:1};
 vm.runInContext("observeStepRate("+JSON.stringify(next)+")",x.context);x.paint(next,null);assert.match(x.get("liveStats").innerHTML,/Collecting samples/);
});
