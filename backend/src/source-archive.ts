import {AccountingError, parseSource, type Snapshot, type Source, type Statement, type Row} from './accounting';
import {sha256} from './storage/hash';
import {bindings} from './storage/bindings';
import {overlapNode} from './daily-validation';

export const ARCHIVE_VERSION = 1;
export const PARSER_VERSION = 'daily-2';
import {canonical,storeObject,checkedObject,type ObjectRef} from './storage/objects';
export {canonical,storeObject,checkedObject,type ObjectRef} from './storage/objects';
export type ArchiveBase = {id:string; source_hashes:string; archive_key:string|null; archive_hash:string|null};
type ArchivedDay = {statement:Statement; digest:string; sources:string[]; instruments:{hash:string; rows:Row[]}[]};
export type SourceManifest = {version:number; parser:string; accountHash:string; period:string[]; sources:Snapshot['sources']; months:{month:string; ref:ObjectRef}[]};
export class ArchivePending extends Error {}
const digestOf = (value:unknown) => sha256(new TextEncoder().encode(canonical(value)));

// Reproduce the old *reference* only. These lossy FX rows must never enter
// replay. A missing root has no trustworthy parser tag, so require a complete
// byte-for-byte commitment to one known format under the saved D1 digest.
async function legacyManifestHash(manifest:SourceManifest, months:Map<string,ArchivedDay[]>, renew:()=>Promise<void>) {
  const legacy:SourceManifest = {...manifest, parser:'daily-1', months:[]};
  for (const {month} of manifest.months) {
    await renew();
    const entries:ArchivedDay[] = [];
    for (const day of months.get(month)!) {
      const node = day.statement.node;
      const rates = (node.ConversionRates as {ConversionRate:Row[]}).ConversionRate;
      const rows = rates.map(({reportDate: _, ...rate}) => rate).sort((a,b) =>
        a.fromCurrency.localeCompare(b.fromCurrency) || a.toCurrency.localeCompare(b.toCurrency) || a.rate.localeCompare(b.rate));
      const previous = {...node, ConversionRates:{ConversionRate:rows}};
      entries.push({...day, statement:{...day.statement, node:previous}, digest:await digestOf(previous)});
    }
    const hash = await digestOf(entries);
    legacy.months.push({month, ref:{key:`ledger/months/v1/${hash}.json`, hash}});
  }
  return digestOf(legacy);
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
  if(base && !force && Boolean(base.archive_key)!==Boolean(base.archive_hash)) {
    throw new AccountingError('ARCHIVE_REBUILD','快照的历史归档引用不完整');
  }
  const hashes=[...new Set([...(base?JSON.parse(base.source_hashes) as string[]:[]),...added])];
  let manifest:SourceManifest|undefined;
  const months=new Map<string,ArchivedDay[]>(), metadata=new Map<string,Snapshot['sources'][number]>();
  if(base?.archive_key && base.archive_hash && !force) {
    let needsRebuild=false;
    try {
      manifest=await checkedObject<SourceManifest>({key:base.archive_key,hash:base.archive_hash});
      if(manifest.version!==ARCHIVE_VERSION || !['daily-1',PARSER_VERSION].includes(manifest.parser)) throw new AccountingError('ARCHIVE_VERSION','历史归档版本尚未支持');
      if(JSON.stringify(manifest.sources.map(s=>s.hash))!==base.source_hashes) throw new AccountingError('ARCHIVE_SOURCES','历史归档与快照来源不一致');
      needsRebuild=manifest.parser!==PARSER_VERSION;
      if(!needsRebuild) for(const part of manifest.months) {
        await renew();
        months.set(part.month,await checkedObject<ArchivedDay[]>(part.ref));
      }
    } catch(error) {
      if(!(error instanceof AccountingError) || !['ARCHIVE_MISSING','ARCHIVE_HASH'].includes(error.code)) throw error;
      needsRebuild=true;
    }
    if(needsRebuild) {
      const rebuilt=await buildSourceArchive({...base,archive_key:null,archive_hash:null},[],renew);
      months.clear();
      for(const part of rebuilt.manifest.months) {
        await renew();
        months.set(part.month,await checkedObject<ArchivedDay[]>(part.ref));
      }
      if(rebuilt.ref.hash!==base.archive_hash &&
        (manifest?.parser===PARSER_VERSION || await legacyManifestHash(rebuilt.manifest,months,renew)!==base.archive_hash)) {
        throw new AccountingError('ARCHIVE_REBUILD','历史归档重建结果不一致');
      }
      manifest=rebuilt.manifest;
    }
    for(const source of manifest!.sources) metadata.set(source.hash,source);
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
      const digest=await digestOf(statement.node);
      const previous=days.get(statement.date);
      if(previous) {
        // Retain daily-2 physical digests for recovery. Compare effective
        // dates on a miss so existing monthly blocks and caches also work.
        if(previous.digest!==digest &&
          canonical(overlapNode(previous.statement.node,statement.date))!==canonical(overlapNode(statement.node,statement.date))) {
          throw new AccountingError('OVERLAP_CONFLICT','历史归档与新日报内容冲突');
        }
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
    const hash=await digestOf(entries);
    parts.push({month,ref:old?.ref.hash===hash ? old.ref : await storeObject('ledger/months/v1',entries)});
  }
  const ordered=[...days.values()].sort((a,b)=>a.statement.date.localeCompare(b.statement.date));
  if(!ordered.length) throw new AccountingError('EMPTY_REPORT','没有可归档的日报');
  const next:SourceManifest={version:ARCHIVE_VERSION,parser:PARSER_VERSION,accountHash:accountHash||'',period:[ordered[0].statement.date,ordered.at(-1)!.statement.date],sources:hashes.map(h=>metadata.get(h)!),months:parts};
  const ref=await storeObject('ledger/manifests/v1',next);
  return {ref,manifest:next,statements:ordered.map(d=>({...d.statement,instruments:d.instruments.flatMap(i=>i.rows)}))};
}
