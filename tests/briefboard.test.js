import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { asCsv, normalizeBrief, summarize } from '../src/workflow.js';

const clock = () => new Date('2026-12-07T12:00:00Z');
const seedBrief = {title:'Create intake page',client:'Upland Studio',category:'Website',priority:'Normal',due:'2026-12-07',outcome:'Publish a mobile page with an approved intro and enquiry link.'};
async function useApp(t,options={}) {
  const s=createApp({testMode:true,seed:false,clock,...options});
  await new Promise((res,rej)=>s.listen(0,'127.0.0.1',res).once('error',rej));
  t.after(()=>new Promise(res=>s.close(res)));
  const base='http://127.0.0.1:'+s.address().port;
  const get=(url)=>fetch(base+url);
  const write=(url,method,data,headers={})=>fetch(base+url,{method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  return {base,get,write};
}
test('serves UI, scripts, health and a real seeded workspace',async t=>{
  const {get}=await useApp(t,{seed:true});
  assert.match(await (await get('/')).text(), /<title>Briefboard/);
  const js=await get('/app.js');
  assert.match(js.headers.get('content-type'),/javascript/);
  assert.deepEqual(await (await get('/health')).json(),{status:'ok'});
  const data=await (await get('/api/workspace')).json();
  assert.equal(data.briefs.length,11);
  assert.equal(data.metrics.open,7);
  assert.equal(data.metrics.completed,4);
  assert.equal(data.metrics.withDue,4);
  assert.equal(data.metrics.onTime,3);
  assert.equal(data.metrics.overdue,2);
});
test('creates a brief, edits details and records the change history',async t=>{
  const {get,write}=await useApp(t);
  const res=await write('/api/briefs','POST',seedBrief);
  assert.equal(res.status,201);
  const b=await res.json();
  assert.equal(b.stage,'Inbox');
  assert.equal(b.version,1);
  assert.deepEqual(b.checks,[false,false,false]);
  const next=await write('/api/briefs/'+b.id,'PATCH',{...seedBrief,kind:'edit',priority:'High',version:b.version});
  assert.equal(next.status,200);
  assert.equal((await next.json()).priority,'High');
  const getBrief=await (await get('/api/briefs/'+b.id)).json();
  assert.equal(getBrief.events.length,2);
  assert.equal(getBrief.events[0].label,'Brief details updated');
  assert.equal((await get('/api/briefs/unknown')).status,404);
});
test('enforces sequential stages, checklist gating and reopening metrics',async t=>{
  const {get,write}=await useApp(t);
  let b=await (await write('/api/briefs','POST',seedBrief)).json();
  const edit=(data)=>write('/api/briefs/'+b.id,'PATCH',{...data,version:b.version});
  assert.equal((await edit({kind:'move',stage:'Review'})).status,409);
  assert.equal((await edit({kind:'check',index:0,done:true})).status,409);
  for(const stage of ['Planned','In progress','Review']) {
    const r=await edit({kind:'move',stage});
    assert.equal(r.status,200);
    b=await r.json();
  }
  assert.equal((await edit({kind:'move',stage:'Delivered'})).status,409);
  for(const index of [0,1,2])b=await (await edit({kind:'check',index,done:true})).json();
  b=await (await edit({kind:'move',stage:'Delivered'})).json();
  assert.equal(b.stage,'Delivered');
  assert.equal(b.deliveredAt,clock().toISOString());
  const m=await (await get('/api/workspace')).json();
  assert.equal(m.metrics.completed,1);
  assert.equal(m.metrics.onTime,1);
  b=await (await edit({kind:'move',stage:'Review'})).json();
  assert.equal(b.deliveredAt,null);
  assert.match(JSON.stringify(b.events),/Review → Delivered/);
  assert.equal((await (await get('/api/workspace')).json()).metrics.completed,0);
});
test('rejects stale changes and keeps the recent update',async t=>{
  const {write,get}=await useApp(t);
  const b=await (await write('/api/briefs','POST',seedBrief)).json();
  const endpoint='/api/briefs/'+b.id;
  assert.equal((await write(endpoint,'PATCH',{kind:'move',stage:'Planned',version:1})).status,200);
  assert.equal((await write(endpoint,'PATCH',{kind:'move',stage:'In progress',version:1})).status,409);
  assert.equal((await(await get(endpoint)).json()).stage,'Planned');
});
test('validates input and refuses cross-origin requests',async t=>{
  const {write}=await useApp(t);
  assert.equal((await write('/api/briefs','POST',{...seedBrief,due:'2026-02-31'})).status,422);
  assert.equal((await write('/api/briefs','POST',{...seedBrief,title:'x'})).status,422);
  assert.equal((await write('/api/briefs','POST',seedBrief,{Origin:'https://example.test'})).status,403);
  assert.equal((await write('/api/briefs','POST',seedBrief,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await write('/api/briefs','POST',{...seedBrief,outcome:'x'.repeat(17000)})).status,413);
  assert.throws(()=>normalizeBrief(null),/object/);
});
test('persists brief and activity in a separate server instance',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'briefboard-test-'));
  const file=path.join(dir,'data.sqlite');
  try{
    let id;
    const run=async fn=>{
      const server=createApp({testMode:true,seed:false,clock,file});await new Promise(r=>server.listen(0,'127.0.0.1',r));
      try{await fn('http://127.0.0.1:'+server.address().port)}finally{await new Promise(r=>server.close(r));}
    };
    await run(async url=>{
      const res=await fetch(url+'/api/briefs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(seedBrief)});
      id=(await res.json()).id;
    });
    await run(async url=>{
      const b=await(await fetch(url+'/api/briefs/'+id)).json();
      assert.equal(b.title,seedBrief.title);
      assert.equal(b.events[0].label,'Brief submitted');
    });
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('CSV export respects stage and neutralizes spreadsheet formulas',async t=>{
  const {write,get}=await useApp(t);
  await write('/api/briefs','POST',{...seedBrief,title:'=SUM(A1,A2)'});
  const csv=await (await get('/api/export.csv?stage=Inbox')).text();
  assert.match(csv,/"'=SUM\(A1,A2\)"/);
  assert.doesNotMatch(await (await get('/api/export.csv?stage=Review')).text(), /SUM/);
  assert.equal((await get('/api/export.csv?stage=Missing')).status,422);
  assert.match(asCsv([{title:'He said "yes"'}]),/"He said ""yes"""/);
});
test('analytics distinguishes missing dates and tests the 14-day boundary',()=>{
  const results=summarize([
    {stage:'Delivered',due:'',createdAt:'2026-11-23T12:00:00Z',deliveredAt:'2026-11-24T12:00:00Z'},
    {stage:'Delivered',due:'2026-12-07',createdAt:'2026-12-04T12:00:00Z',deliveredAt:'2026-12-07T10:00:00Z'},
    {stage:'Delivered',due:'2026-11-23',createdAt:'2026-11-20T12:00:00Z',deliveredAt:'2026-11-23T12:00:00Z'},
    {stage:'Inbox',category:'Website',due:'2026-12-07'},
  ],clock());
  assert.equal(results.completed,2);
  assert.equal(results.withDue,1);
  assert.equal(results.onTime,1);
  assert.equal(results.median,2);
  assert.equal(results.overdue,0);
  assert.equal(results.trend[0].count,1);
  assert.equal(summarize([],clock()).median,null);
});
