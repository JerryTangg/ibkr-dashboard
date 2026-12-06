import { env, waitUntil } from 'cloudflare:workers';
import { authorize, json, noStore } from './security';
import { bindings, currentSnapshot, createJob, runJob, writeAudit } from './store';
import { sha256, AccountingError } from './accounting';
import {connectionStatus,saveConnection,disconnect,startSync,kickSync} from './sync';
import {marketManifest,ingestMarket,marketView} from './market-store';
import {optionsSummary} from './options-store';
import {positionAverageCosts} from './position-average-cost';
import {performanceSummary, verifiedOpeningNav} from './performance-store';
import {summarizeAllocation} from './overview-allocation';
import {benchmarkPlan, ingestBenchmarks, readBenchmarks} from './benchmark-store';
import {comparePerformance, PERIODS, type PerformancePeriod} from './performance-comparison';
import {AccessError, accessFailure, handleAccess, requireAccess, requireCsrf, sessionState} from './access';
import {requireService} from './service-access';

async function readLimited(request:Request,limit:number):Promise<Uint8Array> {
  if(Number(request.headers.get('content-length')||0)>limit) throw new AccountingError('FILE_TOO_LARGE','文件超过 20 MB 上限');
  const reader=request.body?.getReader();if(!reader) throw new AccountingError('EMPTY_BODY','请求正文为空');
  const chunks:Uint8Array[]=[];let size=0;
  while(true) {const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>limit){await reader.cancel();throw new AccountingError('FILE_TOO_LARGE','文件超过 20 MB 上限');}chunks.push(r.value);}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}return bytes;
}
async function upload(request:Request,actor:string) {
  const {db,bucket}=bindings(), url=new URL(request.url);
  const name=(url.searchParams.get('name')||'report.xml').replace(/[^\p{L}\p{N}_. -]/gu,'_').slice(0,120);
  if(!name.toLowerCase().endsWith('.xml')) throw new AccountingError('FILE_TYPE','只接受 .xml 报表');
  const bytes=await readLimited(request,20*1024*1024), hash=await sha256(bytes);
  const existing=await db.prepare('SELECT hash FROM sources WHERE hash=?').bind(hash).first();
  if(!existing) {
    const key=`sources/${hash}.xml`;
    await bucket.put(key,bytes,{httpMetadata:{contentType:'application/xml'}});
    await db.prepare('INSERT OR IGNORE INTO sources(hash,name,size,object_key,uploaded_at) VALUES(?,?,?,?,?)').bind(hash,name,bytes.length,key,new Date().toISOString()).run();
    await writeAudit('source_uploaded',actor,hash);
  }
  return json({hash,name,duplicate:!!existing});
}
async function handle(request:Request) {
  const url=new URL(request.url),path=url.pathname.replace(/^\/api\/v1\//,''),method=request.method;
  const actor=authorize(request);
  // Private Sites dispatch remains required in production; each machine also
  // needs an application credential restricted to its exact service purpose.
  if(path.startsWith('market/service/')){
    await requireService(request,env,'market');
    if(path==='market/service/health'&&method==='GET')return json({authorized:true});
    if(path==='market/service/manifest'&&method==='GET')return json(await marketManifest());
    if(path==='market/service/quotes'&&method==='POST')return json(await ingestMarket(JSON.parse(new TextDecoder().decode(await readLimited(request,256*1024)))));
    if(path==='market/service/benchmarks'&&method==='GET')return json(await benchmarkPlan());
    if(path==='market/service/benchmarks'&&method==='POST')return json(await ingestBenchmarks(JSON.parse(new TextDecoder().decode(await readLimited(request,2*1024*1024)))));
    return json({error:'NOT_FOUND'},404);
  }
  // seed is only for controlled private platform validation, never a browser.
  if(path==='seed' && method==='POST') {
    await requireService(request,env,'seed');
    if(url.searchParams.get('action')==='status') {
      const {db}=bindings();
      const id=url.searchParams.get('id');
      const job=await db.prepare('SELECT id,status,stage,error_code FROM jobs WHERE id=?').bind(id).first();
      return json({job});
    }
    if(url.searchParams.get('action')==='commit') {
      const body=await request.json() as {hashes:string[];key:string};
      if(!validHashes(body.hashes)||!body.key||body.key.length>200)return json({error:'INVALID_INPUT'},400);
      return json(await createJob(body.hashes,body.key,'site_owner_service'),202);
    }
    return upload(request,'site_owner_service');
  }
  if(request.headers.has('x-fomo-service-token'))return json({error:'SERVICE_SCOPE_REJECTED'},403);
  if(!actor) return json({error:'UNAUTHENTICATED',message:'请先登录 ChatGPT'},401);
  if(path.startsWith('access/'))return handleAccess(request,env,actor,path);
  const session=await requireAccess(request,env,actor);
  if(!['GET','HEAD'].includes(method))requireCsrf(request,session,env);
  const {db,bucket}=bindings();
  if(path==='performance'&&method==='GET') {
    const period=url.searchParams.get('period')||'all',method=url.searchParams.get('method')||'twr';
    if(!PERIODS.includes(period as PerformancePeriod)||!['twr','mwr'].includes(method))return json({error:'INVALID_PERFORMANCE_RANGE'},400);
    const current=await currentSnapshot();if(!current)return json(null);
    if(url.searchParams.has('snapshot')&&url.searchParams.get('snapshot')!==current.id)return json({error:'SNAPSHOT_CHANGED',message:'账户数据已更新，请刷新页面'},409);
    const [opening,benchmarks]=await Promise.all([verifiedOpeningNav(current),method==='twr'?readBenchmarks():Promise.resolve({series:{},issues:{}})]);
    return json(comparePerformance(current,opening,period as PerformancePeriod,method as 'twr'|'mwr',benchmarks));
  }
  if(path==='market'&&method==='GET')return json(await marketView());
  if(path==='connection'&&method==='GET'){await kickSync();return json(await connectionStatus());}
  if(path==='connection'&&method==='POST')return json(await saveConnection(JSON.parse(new TextDecoder().decode(await readLimited(request,4096))),actor));
  if(path==='connection/disconnect'&&method==='POST'){await disconnect(actor);return json({configured:false});}
  if(path==='sync'&&method==='POST')return json(await startSync(actor),202);
  if(path==='data' && method==='GET') {
    const current=await currentSnapshot();
    if (!current) return json(null);
    const [options, performance] = await Promise.all([optionsSummary(current), performanceSummary(current)]);
    return json({snapshotId:current.id,...current.data,optionsSummary:options,performance,allocation:summarizeAllocation(current.data),positionAverageCosts:positionAverageCosts(current.data)});
  }
  if(path==='status' && method==='GET') {
    const [jobs,sources,snapshots]=await Promise.all([
      db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 20').all(),
      db.prepare('SELECT hash,name,size,uploaded_at FROM sources ORDER BY uploaded_at DESC LIMIT 50').all(),
      db.prepare('SELECT id,as_of,version,created_at FROM snapshots ORDER BY created_at DESC LIMIT 20').all(),
    ]);
    return json({jobs:jobs.results,sources:sources.results,snapshots:snapshots.results});
  }
  if(path==='sources' && method==='POST') return upload(request,actor);
  if(path==='imports' && method==='POST') {
    const body=await request.json() as {hashes:string[]};
    const key=request.headers.get('idempotency-key');
    if(!validHashes(body.hashes)||!key||key.length>200) return json({error:'INVALID_IMPORT'},400);
    for(const h of body.hashes) if(!await db.prepare('SELECT hash FROM sources WHERE hash=?').bind(h).first()) return json({error:'SOURCE_NOT_FOUND'},404);
    return json(await createJob(body.hashes,key,actor),202);
  }
  const resume=path.match(/^imports\/([a-f0-9-]{36})\/resume$/);
  if(resume && method==='POST') {
    const job=await db.prepare('SELECT status,updated_at FROM jobs WHERE id=?').bind(resume[1]).first<{status:string;updated_at:string}>();
    if(!job)return json({error:'JOB_NOT_FOUND'},404);
    if(['published','quarantined'].includes(job.status)) return json({error:'JOB_TERMINAL'},409);
    if(job.status==='running'&& Date.now()-Date.parse(job.updated_at)<120000) return json({error:'JOB_STILL_RUNNING'},409);
    waitUntil(runJob(resume[1]));return json({id:resume[1],status:'queued'},202);
  }
  if(path==='rollback' && method==='POST') {
    const {snapshotId}=await request.json() as {snapshotId:string};
    const snapshot=await db.prepare('SELECT object_key FROM snapshots WHERE id=?').bind(snapshotId).first<{object_key:string}>();
    if(!snapshot||!await bucket.head(snapshot.object_key))return json({error:'SNAPSHOT_NOT_FOUND'},404);
    await db.batch([
      db.prepare("UPDATE app_state SET value=? WHERE key='active_snapshot'").bind(snapshotId),
      db.prepare('INSERT INTO audit(id,action,actor,object_id,at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),'snapshot_rollback',actor,snapshotId,new Date().toISOString()),
    ]);
    return json({snapshotId});
  }
  if(path==='export' && method==='GET') {
    const current=await currentSnapshot();if(!current)return json({error:'NO_DATA'},404);
    await writeAudit('snapshot_exported',actor,current.id);
    return new Response(JSON.stringify({snapshotId:current.id,...current.data},null,2),{headers:{...noStore,'Content-Type':'application/json','Content-Disposition':`attachment; filename="ibkr-${current.data.period[1]}.json"`}});
  }
  const source=path.match(/^sources\/([a-f0-9]{64})$/);
  if(source&&method==='GET') {
    const row=await db.prepare('SELECT object_key FROM sources WHERE hash=?').bind(source[1]).first<{object_key:string}>();
    const object=row?await bucket.get(row.object_key):null;if(!object)return json({error:'NOT_FOUND'},404);
    await writeAudit('source_downloaded',actor,source[1]);
    return new Response(object.body,{headers:{...noStore,'Content-Type':'application/xml','Content-Disposition':`attachment; filename="ibkr-${source[1].slice(0,12)}.xml"`}});
  }
  return json({error:'NOT_FOUND'},404);
}
function validHashes(h:unknown):h is string[] {return Array.isArray(h)&&h.length>0&&h.length<=10&&h.every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v));}
export async function handleApi(request:Request) {
  try{
    const response=await handle(request),path=new URL(request.url).pathname;
    if(!path.startsWith('/api/v1/access/')&&!path.startsWith('/api/v1/market/service/')&&path!=='/api/v1/seed'&&response.ok){
      // A long response may finish after expiration or reset. Recheck before
      // handing its body to the browser; polling itself never touches activity.
      const state=sessionState(await requireAccess(request,env,authorize(request)!));
      const headers=new Headers(response.headers);headers.set('X-Fomo-Expires-At',String(state.expiresAt));
      return new Response(response.body,{status:response.status,headers});
    }
    return response;
  }catch(e){
    if(e instanceof AccessError)return accessFailure(e);
    if(e instanceof AccountingError)return json({error:e.code,message:e.message},422);
    if(e instanceof SyntaxError)return json({error:'INVALID_JSON',message:'请求格式无效'},400);
    return json({error:'SERVICE_UNAVAILABLE',message:'服务暂时不可用，请稍后重试'},503);
  }
}

