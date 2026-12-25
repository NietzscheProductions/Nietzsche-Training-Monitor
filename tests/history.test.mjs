import {test} from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import worker from "../dist/server/index.mjs";
const base="https://example.invalid";
const env={DRIVE_CONNECTOR_ID:"fixture",REPORTS_FOLDER_URL:"https://drive.google.com/drive/folders/reports_fixture"};
const app=await readFile(new URL("../web/app.js",import.meta.url),"utf8");
const reports=Array.from({length:21},(_,i)=>({end:(i+1)*10,id:"report"+(i+1),title:"Nietzsche_10_E"+String((i+1)*10).padStart(4,"0")+"_evaluation.json",modified_time:"2026-01-01T00:00:00Z",size:"1000"}));
const rowsFor=end=>Array.from({length:10},(_,i)=>({epoch:end-9+i,accuracy:.35+(end-9+i)/10000,loss:3.3-(end-9+i)/1000,train_loss:2.5,secret:"not projected"}));
const success=structuredContent=>({status:"success",result:{structuredContent}});
const binding={getContext:async()=>({status:"success",connectors:[{connectorId:"fixture",tools:[{actionName:"fetch"},{actionName:"search"}]}]}),invoke:async(cid,action,args)=>{
 assert.equal(cid,"fixture");
 if(action==="search")return success({results:[]});
 if(args.url.endsWith("reports_fixture"))return success({content:JSON.stringify({files:reports})});
 const f=reports.find(r=>args.url.endsWith("/"+r.id+"/view"));assert.ok(f);
 return success({b64_string:Buffer.from(JSON.stringify({version:"0.10",end:f.end,rows:rowsFor(f.end),tests:{[f.end]:{counts:{both_correct:9},good_written:5,items:[{question:"private question"}]}}})).toString("base64")});
}};
const request=(path,body)=>worker.fetch(new Request(base+path,{method:"POST",headers:{origin:base,"Content-Type":"application/json"},body:JSON.stringify(body)}),env,{props:{CONNECTORS:binding}});
test("historical report manifest includes all 21 blocks; history endpoint returns actual projected rows in bounded batches",async()=>{
 const j=await (await request("/api/snapshot",{})).json(),m=j.models.find(m=>m.version==="0.10");
 assert.equal(m.historyReports.length,21);assert.equal(m.rows[0].epoch,201);
 const map=new Map();for(let i=0;i<21;i+=4){
  const ends=reports.slice(i,i+4).map(r=>r.end);
  const r=await request("/api/history",{version:"0.10",ends});assert.equal(r.status,200);
  const h=await r.json();for(const b of h.batches){assert.equal(b.key,m.historyReports.find(x=>x.end===b.end).key);assert.deepEqual(b.tests[b.end],{counts:{both_correct:9},good_written:5});for(const row of b.rows){assert.equal(row.secret,undefined);map.set(row.epoch,row)}}
 }
 assert.equal(map.size,210);assert.equal(map.has(0),false);assert.ok(Array.from({length:210},(_,i)=>map.has(i+1)).every(Boolean));
 const bad=await request("/api/history",{version:"0.10",ends:[1,2,3,4,5]});assert.equal(bad.status,400);
 const missing=await (await request("/api/history",{version:"0.10",ends:[999]})).json();assert.deepEqual(missing.batches,[]);
});
test("chart assembles all epochs, starts at zero without inventing a point, and does not connect missing epochs",()=>{
 const el={innerHTML:""};
 const ctx=vm.createContext({num:x=>typeof x==="number"&&Number.isFinite(x),esc:String,fmt:(v,n=3)=>v.toFixed(n),pct:v=>(100*v).toFixed(2)+"%",epoch:null,$:()=>el});
 vm.runInContext(app.slice(app.indexOf("function chart("),app.indexOf("// Checkpoint comparison")),ctx);
 ctx.model={rows:rowsFor(210),historyReports:reports.map(r=>({end:r.end,key:r.id}))};
 ctx.history=new Map(reports.slice(0,-1).map(r=>[r.id,rowsFor(r.end)]));
 assert.equal(vm.runInContext("allChartRows(model,history).length",ctx),210);
 vm.runInContext('chart("lossChart",allChartRows(model,history),[{key:"loss",color:"#fff",label:"Loss"}])',ctx);
 assert.match(el.innerHTML,/>0<\/text>/);assert.match(el.innerHTML,/>210<\/text>/);assert.match(el.innerHTML,/Epoch 1:/);assert.match(el.innerHTML,/Epoch 210:/);assert.doesNotMatch(el.innerHTML,/Epoch 0:/);
 vm.runInContext('chart("lossChart",[{epoch:1,loss:3},{epoch:2,loss:2},{epoch:4,loss:2},{epoch:5,loss:1}], [{key:"loss",color:"#fff",label:"Loss"}])',ctx);
 assert.equal((el.innerHTML.match(/<polyline/g)||[]).length,2);
});
test("0.10 and 0.11 chronology has separate series and excludes the old experiment",()=>{
 const ctx=vm.createContext({num:x=>typeof x==="number"&&Number.isFinite(x)});
 vm.runInContext(app.slice(app.indexOf("const chartHistoryCache="),app.indexOf("// Checkpoint comparison")),ctx);
 ctx.items=[{version:"0.10",rows:[{epoch:251,loss:3.1,accuracy:.4},{epoch:260,loss:3.2,accuracy:.39}]},{version:"0.11",rows:[{epoch:1,loss:5,accuracy:.1},{epoch:261,loss:3.15,accuracy:.4},{epoch:262,loss:3.14,accuracy:.41}]}];
 const rows=JSON.parse(vm.runInContext("JSON.stringify(timelineRows(items))",ctx));
 assert.deepEqual(rows.map(r=>r.epoch),[251,260,261,262]);
 assert.equal(rows[1]["loss_0.10"],3.2);assert.equal(rows[1]["loss_0.11"],undefined);
 assert.equal(rows[2]["loss_0.11"],3.15);assert.equal(rows[2]["loss_0.10"],undefined);
});
