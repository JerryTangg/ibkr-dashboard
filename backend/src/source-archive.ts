import {AccountingError, parseSource, sha256, type Snapshot, type Source, type Statement, type Row} from './accounting';
import {bindings} from './store';

export const ARCHIVE_VERSION = 1;
export const PARSER_VERSION = 'daily-1';
export type ObjectRef = {key:string; hash:string};
export type ArchiveBase = {id:string; source_hashes:string; archive_key:string|null; archive_hash:string|null};
type ArchivedDay = {statement:Statement; digest:string; sources:string[]; instruments:{hash:string; rows:Row[]}[]};
export type SourceManifest = {version:number; parser:string; accountHash:string; period:string[]; sources:Snapshot['sources']; months:{month:string; ref:ObjectRef}[]};
export class ArchivePending extends Error {}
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
export async function readSourceManifest(ref:ObjectRef) {
  const manifest=await checkedObject<SourceManifest>(ref);
  if(manifest.version!==ARCHIVE_VERSION || manifest.parser!==PARSER_VERSION) throw new AccountingError('ARCHIVE_VERSION','历史归档版本需要迁移');
  return manifest;
}
export async function archiveStatements(manifest:SourceManifest) {
  const result:Statement[]=[];
  for(const part of manifest.months) {
    const days=await checkedObject<ArchivedDay[]>(part.ref);
    for(const day of days) result.push({...day.statement,instruments:day.instruments.flatMap(i=>i.rows)});
  }
  return result;
}
async function rawSource(hash:string) {
  const {db,bucket}=bindings();
  const meta=await db.prepare('SELECT name,object_key FROM sources WHERE hash=?').bind(hash).first<{name:string;object_key:string}>();
  if(!meta) throw new AccountingError('MISSING_SOURCE','未找到原始文件');
  const object=await bucket.get(meta.object_key);
  if(!object) throw new AccountingError('MISSING_SOURCE','原始文件不可读取');
  const source=await parseSource(new Uint8Array(await object.arrayBuffer()),meta.name);
  if(source.hash!==hash) throw new AccountingError('SOURCE_HASH_MISMATCH','原始文件哈希校验失败');
  return source;
}
// Verified parsed sources also serve as durable migration checkpoints. Only D1
// references authorize reuse; a guessed object path never supplies trusted data.
async function parsedSource(hash:string, budget:{remaining:number}, renew:()=>Promise<void>, force=false):Promise<Source> {
  const {db}=bindings(), key=`ledger:source:${PARSER_VERSION}:${hash}`;
  await renew();
  if(!force) {
    const row=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();
    if(row) {
      try {
        const cached=await checkedObject<Source>(JSON.parse(row.value));
        if(cached.hash===hash) return cached;
      } catch { /* Reconstruct a missing or damaged checkpoint from the original. */ }
    }
    if(budget.remaining--<=0) throw new ArchivePending();
  }
  const source=await rawSource(hash);
  const ref=await storeObject('ledger/sources/'+PARSER_VERSION,source);
  await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(ref)).run();
  return source;
}
export async function buildSourceArchive(base:ArchiveBase|null, added:string[], renew=async()=>{}, force=false) {
  const hashes=[...new Set([...(base?JSON.parse(base.source_hashes) as string[]:[]),...added])];
  let manifest:SourceManifest|undefined;
  const months=new Map<string,ArchivedDay[]>(), metadata=new Map<string,Snapshot['sources'][number]>();
  if(base?.archive_key && base.archive_hash && !force) {
    let incompatible=false;
    try {
      manifest=await checkedObject<SourceManifest>({key:base.archive_key,hash:base.archive_hash});
      incompatible=manifest.version!==ARCHIVE_VERSION || manifest.parser!==PARSER_VERSION;
      if(incompatible) throw new AccountingError('ARCHIVE_VERSION','历史归档版本需要迁移');
      if(JSON.stringify(manifest.sources.map(s=>s.hash))!==base.source_hashes) throw Error('ARCHIVE_SOURCES');
      for(const part of manifest.months) {await renew(); months.set(part.month,await checkedObject<ArchivedDay[]>(part.ref));}
      for(const source of manifest.sources) metadata.set(source.hash,source);
    } catch {
      const rebuilt=await buildSourceArchive({...base,archive_key:null,archive_hash:null},[],renew);
      if(!incompatible && rebuilt.ref.hash!==base.archive_hash) throw new AccountingError('ARCHIVE_REBUILD','历史归档重建结果不一致');
      manifest=rebuilt.manifest; months.clear(); metadata.clear();
      for(const part of manifest.months) months.set(part.month,await checkedObject<ArchivedDay[]>(part.ref));
      for(const source of manifest.sources) metadata.set(source.hash,source);
    }
  }
  const days=new Map([...months.values()].flat().map(d=>[d.statement.date,d]));
  const budget={remaining:3};
  let accountHash=manifest?.accountHash;
  for(const hash of hashes.filter(h=>!metadata.has(h))) {
    const source=await parsedSource(hash,budget,renew,force);
    metadata.set(hash,{hash,name:source.name,size:source.size,days:source.statements.length});
    for(const original of source.statements) {
      const identity=await sha256(new TextEncoder().encode(original.account));
      if(accountHash && accountHash!==identity) throw new AccountingError('ACCOUNT_MISMATCH','历史归档属于不同账户');
      accountHash=identity;
      const {instruments=[],...statement}=original;
      const digest=await sha256(new TextEncoder().encode(canonical(statement.node)));
      const previous=days.get(statement.date);
      if(previous) {
        if(previous.digest!==digest) throw new AccountingError('OVERLAP_CONFLICT','历史归档与新日报内容冲突');
        if(!previous.sources.includes(hash)) {previous.sources.push(hash); previous.instruments.push({hash,rows:instruments});}
      } else {
        const entry={statement,digest,sources:[hash],instruments:[{hash,rows:instruments}]};
        const month=statement.date.slice(0,6), entries=months.get(month)||[];
        entries.push(entry); months.set(month,entries); days.set(statement.date,entry);
      }
    }
  }
  const parts:SourceManifest['months']=[];
  for(const [month,entries] of [...months].sort(([a],[b])=>a.localeCompare(b))) {
    await renew();
    entries.sort((a,b)=>a.statement.date.localeCompare(b.statement.date));
    const old=manifest?.months.find(p=>p.month===month);
    const hash=await sha256(new TextEncoder().encode(canonical(entries)));
    parts.push({month,ref:old?.ref.hash===hash ? old.ref : await storeObject('ledger/months/v1',entries)});
  }
  const ordered=[...days.values()].sort((a,b)=>a.statement.date.localeCompare(b.statement.date));
  if(!ordered.length) throw new AccountingError('EMPTY_REPORT','没有可归档的日报');
  const next:SourceManifest={version:ARCHIVE_VERSION,parser:PARSER_VERSION,accountHash:accountHash||'',period:[ordered[0].statement.date,ordered.at(-1)!.statement.date],sources:hashes.map(h=>metadata.get(h)!),months:parts};
  const ref=await storeObject('ledger/manifests/v1',next);
  // A damaged archive rebuilt under the same format must reproduce its identity.
  if(base?.archive_hash && !manifest && !force && base.archive_key?.includes('/v1/') &&
    added.every(h=>(JSON.parse(base.source_hashes) as string[]).includes(h)) && ref.hash!==base.archive_hash) throw new AccountingError('ARCHIVE_REBUILD','历史归档重建结果不一致');
  return {ref,manifest:next,statements:ordered.map(d=>({...d.statement,instruments:d.instruments.flatMap(i=>i.rows)}))};
}
