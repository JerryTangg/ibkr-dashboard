import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {parseSource,replay} from '../backend/src/accounting';
import {cashXml} from './fixtures/ledger';
import {createHash} from 'node:crypto';

test('500 stable contract histories have zero additional PUTs, one changed history writes once, and composed details remain snapshot-bound', async () => {
  const built=await build({stdin:{contents:`import {createViews,pageView} from './backend/src/ledger-views';import {bindings} from './backend/src/storage/bindings';export default{async fetch(r){const body=await r.json();globalThis.counts={get:0,put:0,historyPut:0};const created=await createViews(body.id,body.snapshot,body.statements,async()=>{},true,body.base);const header={id:body.id,as_of:body.snapshot.period[1],view_key:created.ref.key,view_hash:created.ref.hash};return Response.json({...created,counts:globalThis.counts,detail:await pageView(header,new URLSearchParams({view:'detail',conid:'1'}))});}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers'],plugins:[{name:'count-storage',setup(b){b.onLoad({filter:/storage\/bindings\.ts$/},()=>({loader:'ts',contents:`import {env} from 'cloudflare:workers';export function bindings(){return {db:env.DB,bucket:new Proxy(env.BUCKET,{get(target,key){const method=target[key];if(typeof method!=='function')return method;return (...args)=>{if(globalThis.counts&&['get','put'].includes(key)){globalThis.counts[key]++;if(key==='put'&&args[0].includes('/history'))globalThis.counts.historyPut++;}return method.apply(target,args);};}})};}` }));}}]});
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',d1Databases:['DB'],r2Buckets:['BUCKET']});
  try {
    const source=await parseSource(new TextEncoder().encode(cashXml()),'synthetic.xml'),snapshot=replay([source]);
    snapshot.options=Array.from({length:500},(_,i)=>({conid:String(i+1),currency:'USD',assetCategory:'OPT'}));
    const call=async(id:string,base?:unknown)=>{const r=await mf.dispatchFetch('https://test/build',{method:'POST',body:JSON.stringify({id,base,snapshot,statements:source.statements})});assert.equal(r.status,200,await r.clone().text());return r.json() as Promise<any>;};
    const first=await call('a');assert.equal(first.counts.historyPut,500);
    const bucket=await mf.getR2Bucket('BUCKET'),text=JSON.stringify({version:1,parser:'daily-2',sources:snapshot.sources,accountHash:createHash('sha256').update('SYNTH').digest('hex')});
    await bucket.put('source-manifest',text);
    const base={id:'a',as_of:snapshot.period[1],source_hashes:JSON.stringify(snapshot.sources.map(s=>s.hash)),view_key:first.ref.key,view_hash:first.ref.hash,archive_key:'source-manifest',archive_hash:createHash('sha256').update(text).digest('hex')};
    const second=await call('b',base);assert.equal(second.counts.historyPut,0);assert.equal(second.counts.put,6);
    assert.deepEqual(second.manifest.details,first.manifest.details);
    assert.deepEqual({...second.detail,snapshotId:'a'},first.detail);
    snapshot.trades.push({conid:'1',tradeID:'changed',assetCategory:'OPT',quantity:'1'});
    const changed=await call('c',base);assert.equal(changed.counts.historyPut,1);
    assert.equal(changed.detail.snapshotId,'c');assert.equal(changed.detail.trades[0].tradeID,'changed');
    const oldRef=first.manifest.details['1'];await bucket.put(oldRef.key,'synthetic corruption');
    snapshot.trades=[];
    const repair=await call('d',base);assert.notEqual(repair.manifest.details['1'].key,oldRef.key);
    assert.equal(await (await bucket.get(oldRef.key))!.text(),'synthetic corruption');
  } finally {await mf.dispose();}
});

test('missing or corrupt optional view indexes do not quarantine a verified daily import',async()=>{
  const {createLedgerFixture}=await import('./fixtures/ledger-worker');
  const f=await createLedgerFixture();
  try {
    const first=await f.importXml(cashXml());
    assert.equal(first.status,'published');
    for(const [date,fault] of [['20261103','missing'],['20261104','corrupt']]) {
      const previous=await f.active();
      const key=(await f.db.prepare('SELECT view_key FROM snapshots WHERE id=?').bind(previous).first<string>('view_key'))!;
      if(fault==='missing')await f.bucket.delete(key);else await f.bucket.put(key,'corrupt');
      const next=await f.importXml(cashXml(date));
      assert.equal(next.status,'published',String(next.error_code));
      assert.equal(await f.active(),next.snapshot_id);
      const view=await f.json<{asOf:string;snapshotId:string}>('data?view=positions&snapshot='+next.snapshot_id);
      assert.equal(view.asOf,date);assert.equal(view.snapshotId,next.snapshot_id);
      if(fault==='corrupt')assert.equal(await (await f.bucket.get(key))?.text(),'corrupt');
    }
  } finally {await f.mf.dispose();}
});
