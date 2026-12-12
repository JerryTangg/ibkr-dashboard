import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {acceptsEarnings, createEarningsChannel} from '../frontend/src/modules/options/earnings-order';
import type {ContractEarnings} from '../backend/src/option-earnings/types';

const item=(status='cancelled',revision:number|null=2,attempt='2026-12-11T10:00:15Z')=>({conid:'1',status,schedule:{issuer:'NASDAQ:MSFT',status,sourceRevision:revision??undefined,attemptedAt:attempt}} as ContractEarnings);
test('late announcements cannot replace newer cancellation, rescheduling or same-revision evaluation', () => {
  assert.equal(acceptsEarnings(item(),item('before_expiry',1),'2026-12-11T10:00:15Z','2026-12-11T10:00:00Z'),false);
  assert.equal(acceptsEarnings(item(),item('before_expiry',null)),false);
  assert.equal(acceptsEarnings(item(),item('before_expiry',3)),true);
  assert.equal(acceptsEarnings(item(),item('before_expiry',2),'2026-12-11T10:00:15Z','2026-12-11T10:00:00Z'),false);
  assert.equal(acceptsEarnings(item('cancelled',null),item('before_expiry',null,'2026-12-11T10:00:00Z')),false);
});

test('reopened drawer replays cancellation, rejects a late list response and forgets values on snapshot change or lock', () => {
  const channel=createEarningsChannel(), list:string[]=[], drawer:string[]=[];
  const emit=(snapshotId:string, status:string, revision:number)=>channel.publish({snapshotId,items:[item(status,revision)],evaluatedAt:'2026-12-11T10:00:15Z'});
  const open=()=>channel.subscribe('a',items=>drawer.push(...items.map(i=>i.status)));
  channel.subscribe('a',items=>list.push(...items.map(i=>i.status)));
  const close=open();
  emit('a','cancelled',2);
  close();
  open();
  emit('a','before_expiry',1);
  assert.deepEqual(list,['cancelled']);
  assert.deepEqual(drawer,['cancelled','cancelled']);
  channel.subscribe('b',()=>{});
  emit('a','before_expiry',3);
  assert.equal(channel.current('1'),undefined);
  emit('b','before_expiry',1);
  assert.equal(channel.current('1')?.status,'before_expiry');
  channel.clear();
  emit('b','cancelled',2);
  assert.equal(channel.current('1'),undefined);
});

test('independent Worker instances share atomic issuer revisions and return the winning cancellation to a late writer', async () => {
  const built=await build({stdin:{contents:`import {nextEarningsRevision,commitEarningsSchedule} from './backend/src/option-earnings/cache';export default {async fetch(request,env){const url=new URL(request.url);if(url.pathname.startsWith('/b/')){url.pathname=url.pathname.slice(2);return env.OTHER.fetch(new Request(url,request));}return Response.json(url.pathname==='/next'?await nextEarningsRevision('MSFT'):await commitEarningsSchedule('MSFT',await request.json()));}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers']});
  const base={modules:true as const,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',d1Databases:{DB:'synthetic-earnings'},r2Buckets:{BUCKET:'synthetic-earnings'}};
  const mf=new Miniflare({workers:[{...base,name:'a',serviceBindings:{OTHER:'b'}},{...base,name:'b'}]});
  try {
    const db=await mf.getD1Database('DB','a');await db.exec('CREATE TABLE app_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    const call=async(path:string,body?:unknown)=>{const r=await mf.dispatchFetch('https://test'+path,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});const text=await r.text();assert.equal(r.status,200,text);return JSON.parse(text);};
    const first=await call('/next'),second=await call('/b/next');assert.equal(second,first+1);
    const cancelled={...item().schedule,company:'Synthetic',event:null,checkedAt:null,reason:'Synthetic cancellation',sourceRevision:second};
    await call('/b/commit',cancelled);
    const late=await call('/commit',{...cancelled,status:'confirmed',sourceRevision:first});
    assert.equal(late.status,'cancelled');assert.equal(late.sourceRevision,second);
    const newer=await call('/next');const success={...cancelled,status:'confirmed',sourceRevision:newer};await call('/commit',success);
    assert.equal((await call('/b/commit',{...cancelled,status:'unavailable',sourceRevision:second})).sourceRevision,newer);
    const old={...success,sourceRevision:await call('/next'),checkedAt:'2026-12-11T11:00:00Z',event:{date:'2027-01-12',source:{hash:'first'}}};
    await call('/commit',old);
    const revised={...old,sourceRevision:await call('/b/next'),checkedAt:'2026-12-11T11:01:00Z',event:{date:'2027-01-13',source:{hash:'changed'}}};
    const failed={...old,sourceRevision:await call('/next'),status:'unavailable',event:null,lastKnown:old.event};
    await call('/b/commit',revised);
    const winner=await call('/commit',failed);
    assert.equal(winner.status,'unavailable');assert.equal(winner.event,null);
    assert.deepEqual(winner.lastKnown,revised.event);assert.equal(winner.checkedAt,revised.checkedAt);
    const history=await db.prepare('SELECT value FROM app_state WHERE key=?').bind('option-earnings:v1:MSFT:revision:changed').first<{value:string}>();
    assert.deepEqual(JSON.parse(history!.value),revised);
  } finally {await mf.dispose();}
});
