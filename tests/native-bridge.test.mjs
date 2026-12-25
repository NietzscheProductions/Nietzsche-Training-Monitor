import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import worker from '../dist/server/index.mjs';
const base='https://private.example.invalid',origin='https://nietzscheproductions.github.io';
test('private data bridge has no visible dashboard and is frame-restricted to the OS origin',async()=>{
 const r=await worker.fetch(new Request(base+'/native-bridge'),{},{});assert.equal(r.status,200);
 assert.match(r.headers.get('content-security-policy'),/frame-ancestors https:\/\/nietzscheproductions\.github\.io/);
 assert.equal(r.headers.get('cache-control'),'private, no-store');
 const html=await r.text();assert.match(html,/native-bridge.js/);assert.doesNotMatch(html,/Live telemetry|Training intelligence|credentials/i);
});
test('authenticated bridge allows only fixed read endpoints from its exact parent and origin',async()=>{
 const r=await worker.fetch(new Request(base+'/native-bridge.js'),{},{});const js=await r.text();
 let handler;const calls=[],sent=[],parent={postMessage:(m,o)=>sent.push([m,o])};
 const ctx=vm.createContext({window:{parent,addEventListener:(_n,fn)=>handler=fn},fetch:async(p,opts)=>{calls.push([p,opts]);return {ok:true,status:200,text:async()=>'{"status":"success","heartbeat":{"epoch":10}}'}},AbortController,setTimeout,clearTimeout});
 vm.runInContext(js,ctx);
 assert.equal(sent[0][0].type,'nietzsche-monitor-ready');assert.equal(sent[0][1],origin);
 const m={type:'nietzsche-monitor-request',id:'test',path:'/api/live'};
 await handler({origin:'https://evil.invalid',source:parent,data:m});await handler({origin,source:{},data:m});assert.equal(calls.length,0);
 await handler({origin,source:parent,data:{...m,path:'/api/arbitrary'}});assert.equal(calls.length,0);
 await handler({origin,source:parent,data:m});assert.equal(calls[0][0],'/api/live');assert.equal(calls[0][1].credentials,'same-origin');assert.equal(sent.at(-1)[0].data.heartbeat.epoch,10);
 assert.ok(sent.every(([,o])=>o===origin));assert.equal(calls[0][1].body,'{}');
 await handler({origin,source:parent,data:{...m,id:'history',path:'/api/history',body:{version:'0.11',ends:[20,21]}}});assert.equal(JSON.parse(calls[1][1].body).ends.length,2);
 await handler({origin,source:parent,data:{...m,id:'invalid',path:'/api/history',body:{version:'0.11',ends:[1,2,3,4,5]}}});assert.equal(calls.length,2);
});

test('first-party popup requires exact origin and opener pairing; only then uses an isolated MessagePort',async()=>{
 const r=await worker.fetch(new Request(base+'/native-bridge.js'),{},{});const js=await r.text();
 let handler;const calls=[],sent=[],portSent=[],parent={postMessage:(m,o)=>sent.push([m,o])},port={postMessage:m=>portSent.push(m),start(){}};
 const popup={opener:parent,addEventListener:(_n,fn)=>handler=fn};popup.parent=popup;
 const ctx=vm.createContext({window:popup,fetch:async(p,opts)=>{calls.push([p,opts]);return {ok:true,status:200,text:async()=>'{"status":"success","heartbeat":{"epoch":10}}'}},AbortController,setTimeout,clearTimeout});
 vm.runInContext(js,ctx);
 assert.equal(sent[0][0].pairSupported,true);assert.equal(sent[0][1],origin);
 const pair={type:'nietzsche-monitor-pair'},req={type:'nietzsche-monitor-request',id:'pop',path:'/api/live'};
 await handler({origin,source:parent,data:req});assert.equal(calls.length,0);
 await handler({origin:'https://evil.invalid',source:parent,data:pair,ports:[port]});assert.equal(port.onmessage,undefined);
 await handler({origin,source:{},data:pair,ports:[port]});assert.equal(port.onmessage,undefined);
 await handler({origin,source:parent,data:pair,ports:[port]});assert.equal(popup.opener,null);assert.equal(portSent[0].type,'nietzsche-monitor-ready');
 await port.onmessage({data:req});assert.equal(calls[0][0],'/api/live');assert.equal(portSent.at(-1).data.heartbeat.epoch,10);
 assert.equal(calls[0][1].credentials,'same-origin');
});
