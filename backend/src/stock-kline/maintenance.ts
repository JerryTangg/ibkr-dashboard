import {bindings} from '../storage/bindings';

const DAY=86400000;
const DELETE_LEASE_MS=120000;
type ObjectRow={object_key:string;hash:string;size:number;delete_token:string|null};
const unreferenced=`NOT EXISTS(SELECT 1 FROM stock_kline_blocks b WHERE b.object_key=stock_kline_objects.object_key) AND NOT EXISTS(SELECT 1 FROM stock_kline_pages p WHERE p.object_key=stock_kline_objects.object_key)`;
const eligible=`object_key GLOB 'stock-kline/objects/*' AND ${unreferenced} AND write_until<=?
  AND ((delete_token IS NULL AND touched_at<=?) OR
       (delete_token IS NOT NULL AND (delete_at IS NULL OR delete_at<=?)))`;
// No HTTP route or scheduler invokes this. Callers must opt into mutation;
// the default only reports registered candidates and unmanaged objects.
export async function collectKlineStorage(options:{dryRun?:boolean;now?:number;limit?:number}={}) {
  const {db,bucket}=bindings(),now=options.now??Date.now(),limit=Math.min(1000,Math.max(1,Math.trunc(options.limit??100))),dryRun=options.dryRun!==false;
  const pages=await db.prepare(`SELECT p.id,p.object_key FROM stock_kline_pages p JOIN stock_kline_tasks t ON t.id=p.task_id WHERE t.complete=1 AND t.completed_at IS NOT NULL AND t.completed_at<=? ORDER BY t.completed_at,p.id LIMIT ?`).bind(now-DAY,limit).all<{id:string;object_key:string}>();
  const tasks=await db.prepare(`SELECT id FROM stock_kline_tasks t WHERE complete=1 AND completed_at IS NOT NULL AND completed_at<=? AND NOT EXISTS(SELECT 1 FROM stock_kline_pages p WHERE p.task_id=t.id) AND NOT EXISTS(SELECT 1 FROM stock_kline_receipts r WHERE json_extract(r.result,'$.restartedTaskId')=t.id) ORDER BY completed_at,id LIMIT ?`).bind(now-7*DAY,limit).all<{id:string}>();
  let removedPages=0,removedTasks=0,deletedObjects=0;
  if(!dryRun) {
    await db.prepare('UPDATE stock_kline_tasks SET completed_at=? WHERE id IN (SELECT id FROM stock_kline_tasks WHERE complete=1 AND completed_at IS NULL LIMIT ?)').bind(now,limit).run();
    for(const page of pages.results)removedPages+=(await db.prepare(`DELETE FROM stock_kline_pages WHERE id=? AND EXISTS(SELECT 1 FROM stock_kline_tasks t WHERE t.id=stock_kline_pages.task_id AND complete=1 AND completed_at<=?)`).bind(page.id,now-DAY).run()).meta.changes;
    for(const task of tasks.results)removedTasks+=(await db.prepare(`DELETE FROM stock_kline_tasks WHERE id=? AND complete=1 AND completed_at<=? AND NOT EXISTS(SELECT 1 FROM stock_kline_pages p WHERE p.task_id=stock_kline_tasks.id) AND NOT EXISTS(SELECT 1 FROM stock_kline_receipts r WHERE json_extract(r.result,'$.restartedTaskId')=stock_kline_tasks.id)`).bind(task.id,now-7*DAY).run()).meta.changes;
  }
  const thresholds=[now,now-DAY,now-DELETE_LEASE_MS];
  const objects=await db.prepare(`SELECT object_key,hash,size,delete_token FROM stock_kline_objects WHERE ${eligible} ORDER BY touched_at,object_key LIMIT ?`).bind(...thresholds,limit).all<ObjectRow>();
  const failures:string[]=[];
  if(!dryRun)for(const object of objects.results) {
    const token=crypto.randomUUID();
    const marked=await db.prepare(`UPDATE stock_kline_objects SET delete_token=?,delete_at=?
      WHERE object_key=? AND delete_token IS ? AND ${eligible}`)
      .bind(token,now,object.object_key,object.delete_token,...thresholds).run();
    if(!marked.meta.changes)continue;
    try {
      await bucket.delete(object.object_key);
      deletedObjects+=(await db.prepare(`DELETE FROM stock_kline_objects WHERE object_key=? AND delete_token=? AND ${unreferenced}`).bind(object.object_key,token).run()).meta.changes;
    } catch {
      // The key remains retired. Only this attempt may release its lease
      // for immediate retry. A crashed process instead ages out naturally.
      failures.push(object.object_key);
      await db.prepare('UPDATE stock_kline_objects SET delete_at=NULL WHERE object_key=? AND delete_token=?')
        .bind(object.object_key,token).run();
    }
  }
  const listing=await bucket.list({prefix:'stock-kline/objects/',limit});
  const registered=listing.objects.length?(await db.prepare('SELECT object_key FROM stock_kline_objects WHERE object_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(listing.objects.map(o=>o.key))).all<{object_key:string}>()).results:[];
  const known=new Set(registered.map(row=>row.object_key));
  const unmanaged=listing.objects.filter(object=>!known.has(object.key)).map(object=>({key:object.key,size:object.size}));
  // Unknown legacy objects have no writer-registration evidence. They are only
  // reported, never automatically adopted or deleted.
  return {dryRun,pageCandidates:pages.results.length,taskCandidates:tasks.results.length,objectCandidates:objects.results.length,candidateBytes:objects.results.reduce((sum,row)=>sum+row.size,0),
    removedPages,removedTasks,deletedObjects,failures,unmanaged,listingTruncated:listing.truncated};
}
