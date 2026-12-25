import {test} from "node:test";
import assert from "node:assert/strict";
import worker from "../dist/server/index.mjs";
const base="https://monitor.invalid", folder="https://drive.google.com/drive/folders/fixture_reports", index="https://drive.google.com/file/d/fixture_index/view", reservations="https://drive.google.com/drive/folders/fixture_reservations";
const env={DRIVE_CONNECTOR_ID:"fixture",REPORTS_FOLDER_URL:folder,REPORT_INDEX_URL:index,TRAINER_RESERVATIONS_FOLDER_URL:reservations,LIVE_TELEMETRY_URL:"https://drive.google.com/file/d/fixture_live/view"};
const generated_at=new Date().toISOString();
const reports=Array.from({length:105},(_,i)=>({id:"report_"+(i+1),title:"Nietzsche_11_E"+String(i+261).padStart(4,"0")+"_evaluation.json",size:"1000",modified_time:generated_at}));
const reservationsFiles=Array.from({length:100},(_,i)=>({id:"reserve_"+i,title:"Nietzsche_11_S"+String(i+161).padStart(4,"0")+"_started.json"}));
const success=structuredContent=>({status:"success",result:{structuredContent}}), raw=o=>success({b64_string:Buffer.from(JSON.stringify(o)).toString("base64")});
const make=(idx={schema:1,folder,generated_at,files:reports.slice(0,95)},full=false)=>{
 let indexCalls=0;
 const binding={getContext:async()=>({status:"success",connectors:[{connectorId:"fixture",tools:[{actionName:"fetch"},{actionName:"search"}]}]}),invoke:async(cid,action,args)=>{
  assert.equal(cid,"fixture");if(action==="search")return success({results:[]});
  if(args.url===folder)return success({content:JSON.stringify({files:full?reports.slice(0,80):reports.slice(5)})});
  if(args.url===reservations)return success({content:JSON.stringify({files:reservationsFiles})});
  if(args.url===index){indexCalls++;return raw(idx)}
  if(args.url===env.LIVE_TELEMETRY_URL)return raw({schema:1,version:"0.11",status:"training",epoch:366,updated_at:generated_at});
  const f=reports.find(x=>args.url.endsWith("/"+x.id+"/view"));assert.ok(f);
  const end=Number(f.title.match(/E(\d+)/)[1]);return raw({version:"0.11",end,rows:[{epoch:end,loss:3.2,accuracy:.37}],tests:{[end]:{counts:{both_correct:7},good_written:5}}});
 }};
 const req=async(path,body={})=>{const r=await worker.fetch(new Request(base+path,{method:"POST",headers:{origin:base,"Content-Type":"application/json"},body:JSON.stringify(body)}),env,{props:{CONNECTORS:binding}});assert.equal(r.status,200);return r.json()};
 return {req,calls:()=>indexCalls};
};
test("bounded folder fetch merges the private index without losing older comparison epochs or latest reports",async()=>{
 const {req,calls}=make();
 const j=await req("/api/snapshot");assert.equal(j.models[0].historyReports.length,105);assert.equal(j.models[0].rows[0].epoch,365);assert.equal(j.models[0].historyListingPartial,true);assert.match(j.errors.join(" "),/private history index/);assert.equal(calls(),1);
 const h=await req("/api/history",{version:"0.11",ends:[261,365]});assert.deepEqual(h.batches.map(b=>b.end),[261,365]);assert.equal(h.batches[0].rows[0].epoch,261);assert.equal(h.batches[0].tests[261].counts.both_correct,7);
 assert.equal(j.reservationListingPartial,true);assert.match(j.errors.join(" "),/reservation listing may be incomplete/);
 const live=await req("/api/live");assert.equal(live.heartbeat.epoch,366);assert.equal(live.heartbeat.status,"training");
});
test("invalid or unrelated private index cannot invent an old report",async()=>{
 const {req}=make({schema:1,folder:"https://drive.google.com/drive/folders/other",generated_at,files:reports.slice(0,95)});
 const j=await req("/api/snapshot");assert.equal(j.models[0].historyReports.length,100);assert.match(j.errors.join(" "),/index unavailable/);
 const h=await req("/api/history",{version:"0.11",ends:[261]});assert.deepEqual(h.batches,[]);
});
test("complete direct listing skips private index",async()=>{
 const {req,calls}=make(undefined,true);const j=await req("/api/snapshot");assert.equal(j.models[0].historyReports.length,80);assert.equal(j.models[0].historyListingPartial,false);assert.equal(calls(),0);
});
