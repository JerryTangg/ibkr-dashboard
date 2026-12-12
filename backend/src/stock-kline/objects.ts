import {bindings} from '../storage/bindings';
import {sha256} from '../storage/hash';
import type {Bar} from './types';
import {fail} from './domain';

export async function saveKlineObject(bars:Bar[]) {
  const bytes=new TextEncoder().encode(JSON.stringify(bars)),hash=await sha256(bytes),now=Date.now();
  if(bytes.length>1024*1024)fail('历史块过大');
  const {db,bucket}=bindings();
  // The primary-key prefix covers both legacy hash.json and hash.uuid.json.
  // Reserve the live generation atomically, but never reuse a physical key
  // after it enters deletion, even if a previous R2 delete timed out.
  // '.' and '/' are adjacent in the key's binary collation. Bound the prefix
  // using that range instead of a pattern longer than D1's GLOB limit.
  const prefix='stock-kline/objects/'+hash;
  const reserved=await db.prepare(`INSERT INTO stock_kline_objects(object_key,hash,size,created_at,touched_at,write_until)
    VALUES(COALESCE((SELECT object_key FROM stock_kline_objects
      WHERE object_key>=? AND object_key<? AND hash=? AND delete_token IS NULL LIMIT 1),?),?,?,?,?,?)
    ON CONFLICT(object_key) DO UPDATE SET touched_at=MAX(stock_kline_objects.touched_at,excluded.touched_at),
      write_until=MAX(stock_kline_objects.write_until,excluded.write_until),size=excluded.size
    WHERE stock_kline_objects.delete_token IS NULL AND stock_kline_objects.hash=excluded.hash
    RETURNING object_key`)
    .bind(prefix+'.',prefix+'/',hash,prefix+'.'+crypto.randomUUID()+'.json',hash,bytes.length,now,now,now+120000)
    .first<{object_key:string}>();
  if(!reserved)fail('历史对象正在回收，请重试','OBJECT_GC_CONFLICT',503);
  const key=reserved.object_key;
  await bucket.put(key,bytes,{httpMetadata:{contentType:'application/json'}});
  return {key,hash};
}
export const objectCommitGuard=`NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN stock_kline_objects o ON o.object_key=j.value WHERE o.object_key IS NULL OR o.delete_token IS NOT NULL)`;
