import {test} from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../web/app.js",import.meta.url),"utf8");
const html=await readFile(new URL("../web/index.html",import.meta.url),"utf8");
function setup(){
 const elements=new Map();const document={hidden:true,getElementById(id){if(!elements.has(id))elements.set(id,{disabled:false,innerHTML:"",textContent:""});return elements.get(id)}};
 const ctx=vm.createContext({document});
 const start=app.indexOf("const $=");
 const end=app.indexOf("function status(");
 vm.runInContext(app.slice(start,end),ctx);
 vm.runInContext(app.slice(app.indexOf("const chartHistoryCache="),app.indexOf("function render(){")),ctx);
 vm.runInContext('models=new Map([["0.9",{version:"0.9",rows:[{epoch:10,accuracy:.4,loss:3,perplexity:20,targets:300}],tests:{10:{counts:{both_correct:7},good_written:6}}}],["0.10",{version:"0.10",rows:[{epoch:80,accuracy:.5,loss:2.5,perplexity:12,targets:400},{epoch:90,accuracy:.6,loss:2,perplexity:7.4,targets:400}],tests:{90:{counts:{both_correct:16},good_written:14}}}],["0.11",{version:"0.11",rows:[],tests:{}}]]);selected="0.10";epoch=90; bindComparison();renderComparison()',ctx);
 return {ctx,elements,evaluate:code=>vm.runInContext(code,ctx),get:id=>document.getElementById(id)};
}
test("comparison is a separate section from telemetry with independent selectors",()=>{
 const section=html.slice(html.indexOf('id="modelComparison"'),html.indexOf('id="epochBody"'));
 for(const id of ["compareVersionA","compareVersionB","compareEpochA","compareEpochB","comparisonMetrics"])assert.match(section,new RegExp('id="'+id+'"'));
 assert.ok(html.indexOf('id="modelComparison"')>html.indexOf('id="liveUpdated"'));
 const {get}=setup();
 assert.match(get("compareSummary").textContent,/Nietzsche 0.9 E10 vs Nietzsche 0.10 E90/);
 assert.match(get("comparisonMetrics").innerHTML,/\+20\.00 pp/);
 assert.match(get("comparisonMetrics").innerHTML,/−1\.000/);
 assert.match(get("compareCaution").textContent,/different validation-token counts/);
 assert.doesNotMatch(get("compareVersionA").innerHTML,/0\.11/);
});
test("same-model epochs, pinned selection, swap, and latest follow work independently",()=>{
 const {get,evaluate}=setup();
 get("compareVersionA").onchange({target:{value:"0.10"}});
 get("compareEpochA").onchange({target:{value:"80"}});
 assert.match(get("compareSummary").textContent,/0.10 E80 vs Nietzsche 0.10 E90/);
 assert.match(get("comparisonMetrics").innerHTML,/\+10\.00 pp/);
 evaluate('models.get("0.10").rows.push({epoch:100,accuracy:.62,loss:1.9,targets:400});renderComparison()');
 assert.match(get("compareSummary").textContent,/E80 vs Nietzsche 0.10 E100/);
 get("swapComparison").onclick();
 assert.match(get("compareSummary").textContent,/E100 vs Nietzsche 0.10 E80/);
 assert.match(get("comparisonMetrics").innerHTML,/−12\.00 pp/);
 assert.equal(evaluate("epoch"),90);
 get("resetComparison").onclick();
 assert.match(get("compareSummary").textContent,/0.9 E10 vs Nietzsche 0.10 E100/);
});
test("missing metrics never become zero; best loss and explicit epoch are resolved from actual rows",()=>{
 const {get,evaluate}=setup();
 get("compareEpochB").onchange({target:{value:"80"}});
 assert.match(get("comparisonMetrics").innerHTML,/Paired answers.*?7\/16.*?—.*?—/);
 assert.equal(evaluate('comparisonRow(models.get("0.10"),"best").epoch'),90);
 assert.equal(evaluate('comparisonRow(models.get("0.10"),"999")'),null);
});

test("historical E130 and current E220 show their own scores and survive a new report",()=>{
 const {get,evaluate}=setup();
 evaluate('models.set("0.10",{version:"0.10",historyReports:[{end:220,key:"recent"},{end:130,key:"old"}],report:{end:220},rows:[{epoch:220,accuracy:.3748,loss:3.2349}],tests:{220:{counts:{both_correct:6},good_written:5}}});chartHistoryCache.set("old",[{epoch:130,accuracy:.3811,loss:3.196}]);historyTestsCache.set("old",{130:{counts:{both_correct:9},good_written:5}});renderComparison()');
 get("compareVersionA").onchange({target:{value:"0.10"}});
 assert.match(get("compareEpochA").innerHTML,/Epoch 130/);
 get("compareEpochA").onchange({target:{value:"130"}});
 assert.match(get("compareSummary").textContent,/E130 vs Nietzsche 0.10 E220/);
 assert.match(get("comparisonMetrics").innerHTML,/Paired answers.*?9\/16.*?6\/16.*?−3/);
 assert.match(get("comparisonMetrics").innerHTML,/Good written answers.*?5\/16.*?5\/16.*?>0</);
 evaluate('models.set("0.10",{version:"0.10",historyReports:[{end:230,key:"new"},{end:220,key:"recent"},{end:130,key:"old"}],report:{end:230},rows:[{epoch:230,accuracy:.38,loss:3.21}],tests:{230:{counts:{both_correct:7}}}});renderComparison()');
 assert.match(get("compareSummary").textContent,/E130 vs Nietzsche 0.10 E230/);
 assert.match(get("comparisonMetrics").innerHTML,/Good written answers.*?5\/16.*?—.*?—/);
});
