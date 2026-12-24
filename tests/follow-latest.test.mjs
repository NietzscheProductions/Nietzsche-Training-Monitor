import {test} from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../web/app.js",import.meta.url),"utf8");
const html=await readFile(new URL("../web/index.html",import.meta.url),"utf8");
const ctx=vm.createContext({num:x=>typeof x==="number"&&Number.isFinite(x),Date});
vm.runInContext(app.slice(app.indexOf("const vnum="),app.indexOf("function testFor")),ctx);
const evalIn=code=>JSON.parse(vm.runInContext("JSON.stringify("+code+")",ctx));
test("new snapshots follow newest checkpoint unless the user pinned an older one",()=>{
 assert.deepEqual(evalIn("latestEpochSelection([{epoch:79},{epoch:80}],79,true)"),{epoch:80,follow:true});
 assert.deepEqual(evalIn("latestEpochSelection([{epoch:80},{epoch:81}],80,true)"),{epoch:81,follow:true});
 assert.deepEqual(evalIn("latestEpochSelection([{epoch:80},{epoch:81}],80,false)"),{epoch:80,follow:false});
 assert.deepEqual(evalIn("latestEpochSelection([{epoch:81},{epoch:82}],80,false)"),{epoch:82,follow:true});
});
test("default model prefers the active saved production model over an experimental unweighted version",()=>{
 const models=new Map([["0.9",{rows:[{epoch:10}],latestWeight:10}],["0.10",{rows:[{epoch:80}],latestWeight:80}],["0.11",{rows:[{epoch:1}],latestWeight:0}]]);
 ctx.fixture=models;
 assert.equal(vm.runInContext("chooseDefaultVersion(fixture,null,null)",ctx),"0.10");
 assert.equal(vm.runInContext("chooseDefaultVersion(fixture,{version:'0.9',status:'training',updated_at:new Date().toISOString()},null)",ctx),"0.9");
 assert.equal(vm.runInContext("chooseDefaultVersion(fixture,null,{version:'0.10'})",ctx),"0.10");
 assert.match(app,/epoch=value;followLatest=false;versionPinned=true/);
 assert.match(html,/id="followLatest"/);assert.match(html,/id="followModel"/);
});
