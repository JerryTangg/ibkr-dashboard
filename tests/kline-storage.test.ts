import test from 'node:test';
import assert from 'node:assert/strict';
import {createKlineFixture} from './fixtures/stock-kline';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {readFile,readdir} from 'node:fs/promises';

test('history page merge uses the task/page index without a table scan or temporary ordering', async () => {
  const f=await createKlineFixture();
  try {
    await f.db.prepare(`WITH RECURSIVE n(x) AS (SELECT 0 UNION ALL SELECT x+1 FROM n WHERE x<9999) INSERT INTO stock_kline_pages(id,task_id,page,object_key,hash) SELECT 'page-'||x,'task-'||(x%10),CAST(x/10 AS INTEGER),'synthetic/'||x,'hash-'||x FROM n`).run();
    const plan=await f.db.prepare('EXPLAIN QUERY PLAN SELECT object_key,hash FROM stock_kline_pages WHERE task_id=? ORDER BY page').bind('synthetic').all<{detail:string}>();
    const detail=plan.results.map(row=>row.detail).join(';');
    assert.match(detail,/INDEX stock_kline_page_order/);assert.doesNotMatch(detail,/SCAN stock_kline_pages|TEMP B-TREE/);
    const rows=await f.db.prepare('SELECT page,hash FROM stock_kline_pages WHERE task_id=? ORDER BY page').bind('task-3').all<{page:number;hash:string}>();
    assert.equal(rows.results.length,1000);assert.ok(rows.results.every((row,i)=>row.page===i&&row.hash==='hash-'+(i*10+3)));
  } finally {await f.mf.dispose();}
});

test('default GC is read-only and apply protects shared references, pending pages, active writes and restart receipts', async () => {
  const built=await build({stdin:{contents:`import {collectKlineStorage} from './backend/src/stock-kline/maintenance';import {saveKlineObject} from './backend/src/stock-kline/objects';export default {async fetch(r){const body=await r.json();if(body.failDelete)globalThis.syntheticDeleteFailure=true;try{return Response.json(body.save?await saveKlineObject([]):await collectKlineStorage(body));}catch(e){return Response.json({error:e.code}, {status:e.status||500});}}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers'],plugins:[{name:'synthetic-delete-failure',setup(builder){builder.onLoad({filter:/storage\/bindings\.ts$/},()=>({loader:'ts',contents:`import {env} from 'cloudflare:workers';export function bindings(){return {db:env.DB,bucket:new Proxy(env.BUCKET,{get(target,key){const method=target[key];if(typeof method!=='function')return method;return (...args)=>{if(key==='delete'&&globalThis.syntheticDeleteFailure){globalThis.syntheticDeleteFailure=false;throw Error('Synthetic deletion timeout');}return method.apply(target,args);};}})};}`}));}}]});
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',d1Databases:['DB'],r2Buckets:['BUCKET']});
  try {
    const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('BUCKET');
    for(const file of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()) {const sql=await readFile('drizzle/'+file,'utf8');await db.batch(sql.split('--> statement-breakpoint').filter(s=>s.trim()).map(s=>db.prepare(s)));}
    const now=Date.now(),day=86400000,call=async(body:unknown)=>{const r=await mf.dispatchFetch('https://test/',{method:'POST',body:JSON.stringify(body)});assert.equal(r.status,200,await r.clone().text());return r.json() as Promise<any>;};
    async function object(name:string,writeUntil=0) {
      const key='stock-kline/objects/'+name+'.json';await bucket.put(key,'synthetic');
      await db.prepare('INSERT INTO stock_kline_objects(object_key,hash,size,created_at,touched_at,write_until) VALUES(?,?,?,?,?,?)').bind(key,name,9,now-10*day,now-10*day,writeUntil).run();return key;
    }
    const shared=await object('shared'),orphan=await object('orphan'),pending=await object('pending'),writing=await object('writing',now+10000);
    await db.prepare('INSERT INTO stock_kline_blocks VALUES(?,?,?,?,?,?,?,?,?)').bind('block','series',1,'day',shared,'shared','a','z',1).run();
    for(const [id,complete,completed] of [['old',1,now-8*day],['pending',0,null],['receipt',1,now-8*day]] as const)await db.prepare('INSERT INTO stock_kline_tasks(id,series_id,request_key,kind,complete,completed_at) VALUES(?,?,?,?,?,?)').bind(id,'series',id,'initial',complete,completed).run();
    await db.prepare('INSERT INTO stock_kline_pages VALUES(?,?,?,?,?)').bind('page','pending',0,pending,'pending').run();
    await db.prepare('INSERT INTO stock_kline_pages VALUES(?,?,?,?,?)').bind('expired','old',0,shared,'shared').run();
    await db.prepare('INSERT INTO stock_kline_receipts(id,series_id,epoch,batch,hash,cursor,result) VALUES(?,?,?,?,?,?,?)').bind('receipt','series','epoch',1,'hash',0,JSON.stringify({restartedTaskId:'receipt'})).run();
    const before=JSON.stringify((await db.prepare('SELECT * FROM stock_kline_objects ORDER BY object_key').all()).results);
    const preview=await call({now});assert.equal(preview.dryRun,true);assert.equal(preview.deletedObjects,0);assert.equal(before,JSON.stringify((await db.prepare('SELECT * FROM stock_kline_objects ORDER BY object_key').all()).results));
    const applied=await call({now,dryRun:false});assert.equal(applied.removedPages,1);assert.equal(applied.deletedObjects,1);assert.equal(await bucket.get(orphan),null);
    for(const key of [shared,pending,writing])assert.ok(await bucket.head(key));
    await call({now,dryRun:false});assert.equal(await db.prepare("SELECT id FROM stock_kline_tasks WHERE id='old'").first(),null);
    assert.ok(await db.prepare("SELECT id FROM stock_kline_tasks WHERE id='receipt'").first());
    const saved=await call({save:true});
    await db.prepare("UPDATE stock_kline_objects SET delete_token='synthetic-delete',write_until=0 WHERE object_key=?").bind(saved.key).run();
    const replacement=await call({save:true});
    assert.equal(replacement.hash,saved.hash);assert.notEqual(replacement.key,saved.key);
    assert.equal(await db.prepare('SELECT delete_token FROM stock_kline_objects WHERE object_key=?').bind(saved.key).first('delete_token'),'synthetic-delete');
    const again=await call({now,dryRun:false});assert.equal(again.failures.length,0);assert.equal(await bucket.head(saved.key),null);
    assert.ok(await bucket.head(replacement.key));
    const retryObject=await object('retry-delete');
    const failed=await call({now,dryRun:false,failDelete:true});assert.deepEqual(failed.failures,[retryObject]);assert.ok(await bucket.head(retryObject));
    assert.ok(await db.prepare('SELECT delete_token FROM stock_kline_objects WHERE object_key=?').bind(retryObject).first('delete_token'));
    const retried=await call({now,dryRun:false});assert.equal(retried.deletedObjects,1);assert.equal(await bucket.head(retryObject),null);
  } finally {await mf.dispose();}
});

test('an overlapping or expired delete cannot remove a newly referenced generation of the same content', async () => {
  const built=await build({
    stdin:{resolveDir:process.cwd(),contents:`
      import {collectKlineStorage} from './backend/src/stock-kline/maintenance';
      import {saveKlineObject} from './backend/src/stock-kline/objects';
      export default {async fetch(request, env) {
        const againAfter=Number(new URL(request.url).searchParams.get('delay'));
        const first=await saveKlineObject([]), duplicate=await saveKlineObject([]);
        const now=Date.now()+3*86400000;
        let next, nested;
        globalThis.interrupt=async()=>{
          nested=await collectKlineStorage({dryRun:false,now:now+againAfter});
          next=await saveKlineObject([]);
          await env.DB.prepare("INSERT INTO stock_kline_pages(id,task_id,page,object_key,hash) VALUES(?,?,?,?,?)")
            .bind('published','new-task',0,next.key,next.hash).run();
        };
        const outer=await collectKlineStorage({dryRun:false,now});
        return Response.json({first,duplicate,next,nested,outer});
      }}`},
    bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers'],
    plugins:[{name:'overlapping-cleanup',setup(builder){
      builder.onLoad({filter:/storage\/bindings\.ts$/},()=>({loader:'ts',contents:`
        import {env} from 'cloudflare:workers';
        export function bindings(){
          return {db:env.DB,bucket:{
            put:(...args)=>env.BUCKET.put(...args),
            list:(...args)=>env.BUCKET.list(...args),
            delete:async key=>{
              const interrupt=globalThis.interrupt;
              if(interrupt){globalThis.interrupt=null;await interrupt();}
              return env.BUCKET.delete(key);
            }
          }};
        }`}));
    }}],
  });
  for(const delay of [0,600000]) {
    const f=await createKlineFixture({script:built.outputFiles[0].text});
    try {
      const response=await f.mf.dispatchFetch(f.origin+'/?delay='+delay);
      assert.equal(response.status,200,await response.clone().text());
      const {first,duplicate,next,nested,outer}=await response.json() as any;
      assert.deepEqual(first,duplicate);
      assert.deepEqual(outer.failures,[]);
      assert.equal(nested.deletedObjects,delay===0?0:1);
      assert.equal(outer.deletedObjects,delay===0?1:0);
      assert.equal(next.hash,first.hash);
      assert.notEqual(next.key,first.key);
      const bucket=await f.mf.getR2Bucket('BUCKET');
      assert.equal(await bucket.head(first.key),null);
      assert.equal(await (await bucket.get(next.key))?.text(),'[]');
      assert.equal(await f.db.prepare('SELECT count(*) n FROM stock_kline_objects o JOIN stock_kline_pages p ON p.object_key=o.object_key WHERE o.delete_token IS NULL').first('n'),1);
    } finally {await f.mf.dispose();}
  }
});
