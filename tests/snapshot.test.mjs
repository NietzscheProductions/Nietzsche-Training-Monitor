import {test} from "node:test";
import assert from "node:assert/strict";
import worker from "../dist/server/index.mjs";
const base="https://example.invalid";
const env={DRIVE_CONNECTOR_ID:"fixture-connector",REPORTS_FOLDER_URL:"https://drive.google.com/drive/folders/example_reports",MODEL_FOLDERS_JSON:JSON.stringify({"0.9":"https://drive.google.com/drive/folders/example_model"})};
const success=structuredContent=>({status:"success",result:{content:[],structuredContent}});
const binding={
  getContext:async()=>({status:"success",connectors:[{connectorId:"fixture-connector",policy:"enabled",tools:["search","fetch"].map(actionName=>({actionName,inputSchema:{}}))}]}),
  invoke:async(cid,action,args)=>{
    assert.equal(cid,"fixture-connector");
    if(action==="search")return success({results:[]});
    if(action==="fetch"&&args.url.includes("/drive/folders/")){assert.equal(args.download_raw_file,undefined);return success({content:JSON.stringify({files:args.url.endsWith("example_reports")?[{id:"report_fixture",title:"Nietzsche_09_E0010_evaluation.json",size:"1000"}]:[]})})}
    if(action==="fetch")return success({b64_string:Buffer.from(JSON.stringify({version:"0.9",end:10,rows:[{epoch:7,accuracy:.5,loss:2.9,perplexity:18.2},{epoch:10,accuracy:.52,loss:2.6,perplexity:13.46,train_loss:2.4}],tests:{7:{counts:{both_correct:15},good_written:8},10:{counts:{both_correct:12},good_written:10}}})).toString("base64")});
    throw Error("Unexpected action: "+action);
  }
};
test("snapshot returns the matching checkpoint's metrics and quality scores",async()=>{
  const res=await worker.fetch(new Request(base+"/api/snapshot",{method:"POST",headers:{origin:base}}),env,{props:{CONNECTORS:binding}});
  assert.equal(res.status,200);
  const m=(await res.json()).models.find(m=>m.version==="0.9");
  assert.equal(m.rows.find(r=>r.epoch===10).accuracy,.52);
  assert.equal(m.tests["7"].counts.both_correct,15);
  assert.equal(m.tests["10"].counts.both_correct,12);
  assert.equal(m.tests["10"].good_written,10);
});
test("cross-origin requests are forbidden",async()=>{
  const res=await worker.fetch(new Request(base+"/api/snapshot",{method:"POST",headers:{origin:"https://other.invalid"}}),env,{});
  assert.equal(res.status,403);
});
test("site page is served",async()=>{
  const res=await worker.fetch(new Request(base+"/"),env,{});
  assert.equal(res.status,200);assert.match(await res.text(),/Nietzsche/);
});
test("only bounded private heartbeat metrics are returned",async()=>{
 const telemetryEnv={...env,LIVE_TELEMETRY_URL:"https://drive.google.com/file/d/fixture_telemetry/view"};
 const telemetryBinding={...binding,invoke:async(cid,action,args)=>{
  assert.equal(cid,"fixture-connector");assert.equal(action,"fetch");assert.equal(args.url,telemetryEnv.LIVE_TELEMETRY_URL);
  return success({b64_string:Buffer.from(JSON.stringify({schema:1,version:"0.10",status:"training",epoch:21,steps:120,step:40,train_loss:2.4,updated_at:"2026-01-01T00:00:00Z",private_extra:"never returned"})).toString("base64")})
 }};
 const r=await worker.fetch(new Request(base+"/api/live",{method:"POST",headers:{origin:base}}),telemetryEnv,{props:{CONNECTORS:telemetryBinding}});
 const j=await r.json();assert.equal(r.status,200);assert.equal(j.heartbeat.version,"0.10");assert.equal(j.heartbeat.step,40);assert.equal(j.heartbeat.train_loss,2.4);assert.equal(j.heartbeat.private_extra,undefined);
});
test("live endpoint refuses cross-origin access",async()=>{
 const res=await worker.fetch(new Request(base+"/api/live",{method:"POST",headers:{origin:"https://other.invalid"}}),env,{});assert.equal(res.status,403);
});
test("five-second inventory polling does not re-download unchanged report files",async()=>{
 let reportReads=0, modified="2026-12-24T12:00:00Z";
 const b={...binding,invoke:async(cid,action,args)=>{
  if(action==="fetch"&&args.url.endsWith("example_reports"))return success({content:JSON.stringify({files:[{id:"report_fixture",title:"Nietzsche_09_E0010_evaluation.json",size:"1000",modified_time:modified}]})});
  if(action==="fetch"&&args.download_raw_file)reportReads++;
  return binding.invoke(cid,action,args);
 }};
 const make=(rev)=>worker.fetch(new Request(base+"/api/snapshot",{method:"POST",headers:{origin:base,...(rev?{"X-Snapshot-Revision":rev}:{})}}),env,{props:{CONNECTORS:b}});
 const one=await (await make()).json();assert.equal(one.status,"success");assert.match(one.revision,/^[0-9a-f]{64}$/);const before=reportReads;assert.ok(before>0);
 const two=await (await make(one.revision)).json();assert.equal(two.unchanged,true);assert.equal(reportReads,before);
 modified="2026-12-24T12:00:05Z";const three=await (await make(one.revision)).json();assert.equal(three.unchanged,undefined);assert.notEqual(three.revision,one.revision);assert.ok(reportReads>before);
});
test("saturated fetch inventory is marked partial while the evaluation report remains readable",async()=>{
 const weights=Array.from({length:100},(_,i)=>({id:"w"+(i+1),title:"epoch-"+String(i+1).padStart(4,"0")+".npz",size:"10"}));
 const b={...binding,invoke:async(cid,action,args)=>action==="fetch"&&args.url.endsWith("example_model")?success({content:JSON.stringify({files:weights})}):binding.invoke(cid,action,args)};
 const r=await worker.fetch(new Request(base+"/api/snapshot",{method:"POST",headers:{origin:base}}),env,{props:{CONNECTORS:b}});
 const m=(await r.json()).models.find(m=>m.version==="0.9");
 assert.equal(m.inventoryPartial,true);assert.equal(m.weights,100);assert.equal(m.rows.at(-1).epoch,10);
});
test("saturated inventory uses advertised pagination and confirms a complete count",async()=>{
 const weights=Array.from({length:120},(_,i)=>({id:"w"+(i+1),title:"epoch-"+String(i+1).padStart(4,"0")+".npz",size:"10"}));
 let pageCalls=0;
 const b={getContext:async()=>({status:"success",connectors:[{connectorId:"fixture-connector",policy:"enabled",tools:["search","fetch","list_folder_page"].map(actionName=>({actionName}))}]}),
 invoke:async(cid,action,args)=>{
  if(action==="fetch"&&args.url.endsWith("example_model"))return success({content:JSON.stringify({files:weights.slice(0,100)})});
  if(action==="list_folder_page"){pageCalls++;return args.page_token?success({files:weights.slice(100)}):success({files:weights.slice(0,100),next_page_token:"more"})}
  return binding.invoke(cid,action,args)
 }};
 const r=await worker.fetch(new Request(base+"/api/snapshot",{method:"POST",headers:{origin:base}}),env,{props:{CONNECTORS:b}});
 const m=(await r.json()).models.find(m=>m.version==="0.9");assert.equal(pageCalls,2);assert.equal(m.inventoryPartial,false);assert.equal(m.weights,120);assert.equal(m.latestWeight,120);
});
test("only a verified newer reservation is projected, without claiming active execution",async()=>{
 const e={...env,TRAINER_RESERVATIONS_FOLDER_URL:"https://drive.google.com/drive/folders/reservation_fixture"};
 const b={...binding,invoke:async(cid,action,args)=>{
  if(action==="fetch"&&args.url.endsWith("reservation_fixture"))return success({content:JSON.stringify({files:[{id:"reservation_file",title:"Nietzsche_10_E0020_started.json",modified_time:"2026-12-24T12:00:00Z"}]})});
  if(action==="fetch"&&args.url.includes("/reservation_file/"))return success({b64_string:Buffer.from(JSON.stringify({version:"0.10",start:11,end:20,run:"fixture-run-id"})).toString("base64")});
  return binding.invoke(cid,action,args);
 }};
 const r=await worker.fetch(new Request(base+"/api/snapshot",{method:"POST",headers:{origin:base}}),e,{props:{CONNECTORS:b}});
 const j=await r.json();assert.equal(j.status,"success");assert.deepEqual(j.reservation,{version:"0.10",start:11,end:20,reservedAt:"2026-12-24T12:00:00Z"});assert.equal(j.reservation.run,undefined);
});
test("0.11 reservation is keyed by start and an early-stopped completed block does not stay pending",async()=>{
 const e={...env,MODEL_FOLDERS_JSON:JSON.stringify({"0.11":"https://drive.google.com/drive/folders/current_model"}),TRAINER_RESERVATIONS_FOLDER_URL:"https://drive.google.com/drive/folders/reservation_fixture"};
 const files=[{id:"r271",title:"Nietzsche_11_E0271_evaluation.json"},{id:"r260",title:"Nietzsche_10_E0260_evaluation.json"}];
 const b={...binding,invoke:async(cid,action,args)=>{
  if(action==="fetch"&&args.url.endsWith("example_reports"))return success({content:JSON.stringify({files})});
  if(action==="fetch"&&args.url.endsWith("reservation_fixture"))return success({content:JSON.stringify({files:[{id:"start270",title:"Nietzsche_11_S0270_started.json"},{id:"start272",title:"Nietzsche_11_S0272_started.json"},{id:"legacy",title:"Nietzsche_10_E0270_started.json"}]})});
  if(action==="fetch"&&args.url.endsWith("current_model"))return success({content:JSON.stringify({files:[{id:"w271",title:"epoch-0271.npz"}]})});
  if(action==="fetch"&&args.download_raw_file){
   const j=args.url.includes("/start272/")?{version:"0.11",start:272,end:274,run:"private-id"}:args.url.includes("/r271/")?{version:"0.11",start:270,end:271,rows:[{epoch:270,loss:3.2,accuracy:.4},{epoch:271,loss:3.2,accuracy:.4}],parent:{version:"0.11",epoch:269},training:{expansion_first_epoch:265}}:{version:"0.10",end:260,rows:[{epoch:260,loss:3.2,accuracy:.4}]};
   return success({b64_string:Buffer.from(JSON.stringify(j)).toString("base64")});
  }
  return binding.invoke(cid,action,args);
 }};
 const j=await (await worker.fetch(new Request(base+"/api/snapshot",{method:"POST",headers:{origin:base}}),e,{props:{CONNECTORS:b}})).json();
 assert.equal(j.status,"success");assert.deepEqual(j.reservation,{version:"0.11",start:272,end:274});
 assert.equal(j.models.find(m=>m.version==="0.11").report.expansionFirstEpoch,265);
});
