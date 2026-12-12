import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare} from 'miniflare';

test('0008–0011 upgrade populated legacy storage without rewriting snapshots, pending history or receipts',async()=>{
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("synthetic");}}',compatibilityDate:'2026-05-15',d1Databases:['DB']});
  try {
    const db=await mf.getD1Database('DB'),journal=JSON.parse(await readFile('drizzle/meta/_journal.json','utf8')) as {entries:{tag:string}[]};
    const apply=async(tag:string)=>{const sql=await readFile('drizzle/'+tag+'.sql','utf8');await db.batch(sql.split('--> statement-breakpoint').filter(s=>s.trim()).map(s=>db.prepare(s)));};
    for(const {tag} of journal.entries.filter(row=>row.tag<'0008'))await apply(tag);
    await db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)').bind('legacy','immutable.json','20261102','fifo-1.0.2','now','[]').run();
    await db.prepare('INSERT INTO stock_kline_tasks(id,series_id,request_key,kind,page,complete) VALUES(?,?,?,?,?,?)').bind('pending','series','original-key','initial',1,0).run();
    await db.prepare('INSERT INTO stock_kline_tasks(id,series_id,request_key,kind,page,complete) VALUES(?,?,?,?,?,?)').bind('completed','series','done-key','initial',1,1).run();
    await db.prepare('INSERT INTO stock_kline_pages VALUES(?,?,?,?,?)').bind('page','pending',0,'synthetic.json','original-hash').run();
    await db.prepare('INSERT INTO stock_kline_receipts VALUES(?,?,?,?,?,?)').bind('receipt','series','epoch',1,'original-package',1).run();
    for(const {tag} of journal.entries.filter(row=>row.tag>='0008'))await apply(tag);
    const snapshot=(await db.prepare("SELECT * FROM snapshots WHERE id='legacy'").first())!;assert.equal(snapshot.object_key,'immutable.json');assert.equal(snapshot.version,'fifo-1.0.2');assert.equal(snapshot.object_hash,null);
    const pending=(await db.prepare("SELECT * FROM stock_kline_tasks WHERE id='pending'").first())!;assert.equal(pending.request_key,'original-key');assert.equal(pending.page,1);assert.equal(pending.restarts,0);assert.equal(pending.completed_at,null);
    assert.equal(pending.staged_context,null);
    assert.equal((await db.prepare("SELECT completed_at FROM stock_kline_tasks WHERE id='completed'").first())!.completed_at,null);
    const receipt=(await db.prepare("SELECT * FROM stock_kline_receipts WHERE id='receipt'").first())!;assert.equal(receipt.hash,'original-package');assert.equal(receipt.result,null);
    assert.equal((await db.prepare('SELECT count(*) n FROM stock_kline_objects').first())!.n,0);
    assert.equal((await db.prepare("SELECT hash FROM stock_kline_pages WHERE id='page'").first())!.hash,'original-hash');
  } finally {await mf.dispose();}
});
