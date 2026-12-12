import {bindings} from './bindings';
import {sha256} from './hash';
import {AccountingError} from '../accounting-error';
export type ObjectRef = {key:string; hash:string};
export function canonical(value:unknown):string {
  return JSON.stringify(value, (_key,item)=>item && typeof item==='object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item);
}
export async function storeObject(prefix:string, value:unknown):Promise<ObjectRef> {
  const text=canonical(value), hash=await sha256(new TextEncoder().encode(text));
  const key=`${prefix}/${hash}.json`;
  await bindings().bucket.put(key,text,{httpMetadata:{contentType:'application/json'}});
  return {key,hash};
}
export async function checkedObject<T>(ref:ObjectRef):Promise<T> {
  const object=await bindings().bucket.get(ref.key);
  if(!object) throw new AccountingError('ARCHIVE_MISSING','历史归档对象缺失');
  const bytes=new Uint8Array(await object.arrayBuffer());
  if(await sha256(bytes)!==ref.hash) throw new AccountingError('ARCHIVE_HASH','历史归档校验失败');
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}
