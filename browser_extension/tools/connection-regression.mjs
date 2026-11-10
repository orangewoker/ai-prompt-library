import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const read = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const store = {settings:{baseUrl:'https://library.test', authMode:'apikey', apiKey:'test-only',categoryIds:[1]}};
let fetcher = async () => new Response('{}');
const callbacks = [];
const noop = () => {};
const event = {addListener:noop};
const context = vm.createContext({
  console, URL, TextEncoder, Uint8Array, AbortSignal, Response,
  setTimeout: (fn) => {callbacks.push(fn); return callbacks.length;}, clearTimeout:noop,
  fetch: (...args) => fetcher(...args),
  chrome: {
    storage:{local:{get:async key => structuredClone({[key]:store[key]}),set:async patch => {Object.assign(store,structuredClone(patch));}}},
    runtime:{onMessage:event,onInstalled:event,onStartup:event,getURL:x=>x},
    contextMenus:{onClicked:event},commands:{onCommand:event},alarms:{create:noop,onAlarm:event},
    action:{setBadgeText:noop,setBadgeBackgroundColor:noop},notifications:{create:noop},tabs:{sendMessage:async()=>{}}
  }
});
vm.runInContext(read('api.js').replace(/export /g,''), context);
vm.runInContext(read('background.js').replace(/import\s*\{[\s\S]*?\}\s*from '\.\/api.js';/,''),context);
const run = code => vm.runInContext(code,context);
await run('pollsReady');
await run("Promise.all([saveSettings({token:'kept'}),saveSettings({providerId:2}),saveSettings({modelName:'vision'})])");
assert.equal(store.settings.token,'kept'); assert.equal(store.settings.apiKey,'test-only'); assert.equal(store.settings.providerId,2);
console.log('PASS concurrent settings writes preserve credentials and defaults');
fetcher = async url => {if(url.endsWith('/health'))return Response.json({status:'ok'}); throw new Error('offline');};
await assert.rejects(run('bootstrap()'),/无法连接服务/);
assert.equal(store.settings.apiKey,'test-only');
console.log('PASS network failure is not reported as logged out and preserves credentials');
fetcher = async url => url.endsWith('/health') ? Response.json({status:'ok'}) : Response.json({detail:'expired'},{status:401});
const boot = await run('bootstrap()'); assert.equal(boot.authorized,false); assert.match(boot.warning,/24 小时/);
assert.equal(store.settings.token,'kept');
console.log('PASS expired authentication reports cause without deleting credentials');
let called=[];
fetcher = async (url,options) => {
 called.push(url);
 assert.equal(options.headers['X-API-Key'],'test-only');
 if(url.endsWith('/assets/7'))return Response.json({id:7,status:'completed',prompt_text:'完整反推提示词'});
 throw new Error('unexpected route '+url);
};
await run("trackJob('https://library.test|7',{assetId:7,baseUrl:'https://library.test'})");
assert.equal(store.pendingPolls['https://library.test|7'].assetId,7);
await run("activePolls.clear(); resumePolls()");
assert.equal(await run('activePolls.size'),1);
await run("pollJob('https://library.test|7')");
assert.equal(store.lastResult.prompt,'完整反推提示词'); assert.equal(Object.keys(store.pendingPolls).length,0);
assert(!called.some(x=>x.endsWith('/jobs')));
console.log('PASS restart recovery and API-key result retrieval without administrator jobs API');
await run("trackJob('https://other.test|8',{assetId:8,baseUrl:'https://other.test'})");
called=[]; await run("pollJob('https://other.test|8')"); assert.equal(called.length,0);
console.log('PASS pending tasks never send current credentials to a different server');
fetcher=async(url,options)=>{
 const body=new TextDecoder().decode(options.body);
 assert.match(body,/name="mode"\r\n\r\nimage_only/);
 return Response.json({items:[{id:9,status:'unprocessed'}]});
};
await run("uploadImage(settings = {baseUrl:'https://library.test',authMode:'apikey',apiKey:'test-only'}, {bytes:new Uint8Array([1]),categoryId:1,providerId:null})");
console.log('PASS image-only capture explicitly avoids analysis queue');
const opts=read('options.js');
const save=opts.slice(opts.indexOf('async function onSave()'),opts.indexOf('// -------------------------------------------------------------------- 最近结果'));
assert(!/apiKey:|token:|authMode:|baseUrl:/.test(save));
assert(opts.indexOf('await fetchCategories(candidate)')<opts.indexOf('settings = await saveSettings('));
console.log('PASS preferences cannot erase authentication; new keys validated before saving');
// Right-click path: no OS notification or content-script receiver required.
context.chrome.scripting = {executeScript: async options => { assert(options.args[0]); }};
fetcher = async () => Response.json([{id:1}]);
await run("saveSettings({categoryIds:[]})");
run("runCapture = async () => ({assetId:42,status:'processing'})");
await run("captureFromMenu({srcUrl:'https://images.test/a.jpg'},{id:3})");
assert.equal(store.settings.categoryIds[0],1);
assert.match(store.captureStatus.text,/#42/); assert.equal(store.captureStatus.status,'ok');
console.log('PASS right-click auto-selects sole allowed category and confirms upload on page');
run("runCapture = async () => ({assetId:42,status:'duplicate'})");
await run("captureFromMenu({srcUrl:'https://images.test/a.jpg'},{id:3})");
assert.match(store.captureStatus.text,/已经存在/);
run("runCapture = async () => ({assetId:43,status:'pending'})");
await run("captureFromMenu({srcUrl:'https://images.test/a.jpg'},{id:3})");
assert.match(store.captureStatus.text,/不反推/);
console.log('PASS duplicate and image-only outcomes have visible feedback');
context.chrome.scripting.executeScript = async () => {throw new Error('page unavailable');};
run("runCapture = async () => {throw new Error('图片请求超时');}");
await run("captureFromMenu({srcUrl:'https://images.test/a.jpg'},{id:3})");
assert.equal(store.captureStatus.status,'error');assert.match(store.captureStatus.text,/超时/);
console.log('PASS errors remain readable in popup even when page injection and notifications unavailable');
await run("saveSettings({categoryIds:[]})");
fetcher = async () => Response.json([{id:1},{id:2}]);
await run("captureFromMenu({srcUrl:'https://images.test/a.jpg'},{id:3})");
assert.match(store.captureStatus.text,/默认分组/);
console.log('PASS missing category shows actionable error rather than silent return');
fetcher = async () => {throw new Error('offline');};
await run("captureFromMenu({srcUrl:'https://images.test/a.jpg'},{id:3})");
assert.equal(store.captureStatus.status,'error');assert.match(store.captureStatus.text,/无法连接/);
console.log('PASS connectivity failures are caught by right-click handler');
// Image reads must not reuse opaque page caches or send library credentials.
context.Blob = Blob;
context.chrome.permissions = {contains:async()=>true};
fetcher=async (url,options)=>{
 assert.equal(options.credentials,'omit');assert.equal(options.cache,'no-store');
 assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.headers,undefined);
 return new Response(new Uint8Array([1,2,3]),{headers:{'Content-Type':'image/jpeg'}});
};
const image=await run("fetchImageBlob('https://i.pinimg.com/test.jpg',{},null)");
assert.equal(image.blob.size,3);
console.log('PASS Pinterest fetch bypasses page cache and sends no cookies or API key');
let requests=0;
fetcher=async()=>{requests++;throw Error('unexpected request');};
context.chrome.permissions.contains=async()=>false;
await assert.rejects(run("fetchImageBlob('https://i.pinimg.com/test.jpg',{},null)"),/站点访问权限/);
assert.equal(requests,0);
console.log('PASS withheld host permission produces actionable error before fetch');
context.chrome.permissions.contains=async()=>true;
let credentials=[];
fetcher=async(url,options)=>{
 credentials.push(options.credentials);
 return options.credentials==='omit'? new Response('',{status:403}) : new Response(new Uint8Array([1]),{headers:{'Content-Type':'image/png'}});
};
await run("fetchImageBlob('https://private.test/image.png',{},null)");
assert.deepEqual(credentials,['omit','include']);
console.log('PASS other image hosts may retry with cookies after anonymous failure');
