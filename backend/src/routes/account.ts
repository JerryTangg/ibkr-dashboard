import {persistSource,accountStatus,sourcesExist,resumeImport,sourceDownload,seedJobStatus} from '../account-service';
import {activeViewHead, pageView, performanceView, ViewError, optionsConfigurationKey} from '../ledger-views';
import {json, noStore} from '../security';
import {currentSnapshot} from '../storage/snapshots';
import {createJob} from '../store';
import {writeAudit} from '../storage/audit';
import {AccountingError} from '../accounting';
import {connectionStatus, saveConnection, disconnect, startSync, kickSync} from '../sync';
import {optionsSummary} from '../options-store';
import {positionAverageCosts} from '../position-average-cost';
import {performanceSummary, verifiedOpeningNav} from '../performance-store';
import {summarizeAllocation} from '../overview-allocation';
import {readBenchmarks} from '../benchmark-store';
import {comparePerformance, PERIODS, type PerformancePeriod} from '../performance-comparison';
import {advanceDailySync} from '../daily-sync';
import {rollbackSnapshot} from '../rollback';
import {type RouteContext,readLimited} from './http';
async function upload(request:Request,actor:string) {
  const url=new URL(request.url);
  const name=(url.searchParams.get('name')||'report.xml').replace(/[^\p{L}\p{N}_. -]/gu,'_').slice(0,120);
  if(!name.toLowerCase().endsWith('.xml'))throw new AccountingError('FILE_TYPE','只接受 .xml 报表');
  return json(await persistSource(name,await readLimited(request,20*1024*1024),actor));
}
function validHashes(h:unknown):h is string[] {return Array.isArray(h)&&h.length>0&&h.length<=10&&h.every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v));}
export async function accountRoutes(context:RouteContext):Promise<Response|null> {
  const {request,url,path,method,actor,session}=context;
  if(path==='performance'&&method==='GET') {
    const period=url.searchParams.get('period')||'all',method=url.searchParams.get('method')||'twr';
    if(!PERIODS.includes(period as PerformancePeriod)||!['twr','mwr'].includes(method))return json({error:'INVALID_PERFORMANCE_RANGE'},400);
    const head=await activeViewHead(url.searchParams.get('snapshot'));
    if(!head) return json(null);
    if(head.view_key) {
      const compact=await performanceView(head,method==='mwr');
      const benchmarks=method==='twr'?await readBenchmarks():{series:{},issues:{}};
      return json(comparePerformance({id:head.id,data:compact},compact.opening,period as PerformancePeriod,method as 'twr'|'mwr',benchmarks));
    }
    const current=await currentSnapshot();if(!current)return json(null);
    if(url.searchParams.has('snapshot')&&url.searchParams.get('snapshot')!==current.id)return json({error:'SNAPSHOT_CHANGED',message:'账户数据已更新，请刷新页面'},409);
    const [opening,benchmarks]=await Promise.all([verifiedOpeningNav(current),method==='twr'?readBenchmarks():Promise.resolve({series:{},issues:{}})]);
    return json(comparePerformance(current,opening,period as PerformancePeriod,method as 'twr'|'mwr',benchmarks));
  }
  if(path==='connection'&&method==='GET'){await kickSync();return json(await connectionStatus());}
  if(path==='connection'&&method==='POST')return json(await saveConnection(JSON.parse(new TextDecoder().decode(await readLimited(request,4096))),actor));
  if(path==='connection/disconnect'&&method==='POST'){await disconnect(actor);return json({configured:false});}
  if(path==='sync'&&method==='POST')return json(await startSync(actor),202);
  if(path==='sync/daily'&&method==='POST') {
    const input=JSON.parse(new TextDecoder().decode(await readLimited(request,1024)));
    if(url.search || !input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length)return json({error:'INVALID_INPUT'},400);
    return json(await advanceDailySync(actor));
  }
  if(path==='data' && method==='GET') {
    if(url.searchParams.has('view')) {
      const head=await activeViewHead(url.searchParams.get('snapshot'));
      if(!['overview','positions','options','cash','detail'].includes(url.searchParams.get('view')||'')) throw new ViewError('INVALID_VIEW',400,'页面类型无效');
      if(!url.searchParams.get('snapshot')) throw new ViewError('SNAPSHOT_REQUIRED',400,'缺少快照标识');
      const body=head?await pageView(head,url.searchParams):null;
      if(head) await activeViewHead(head.id);
      return json(body);
    }
    const current=await currentSnapshot();
    if (!current) return json(null);
    const averageCosts = positionAverageCosts(current.data);
    const [options, performance] = await Promise.all([optionsSummary(current, averageCosts), performanceSummary(current)]);
    return json({snapshotId:current.id,...current.data,averageCosts,optionsSummary:options,performance,allocation:summarizeAllocation(current.data)});
  }
  if(path==='status' && method==='GET')return json(await accountStatus(url.searchParams.get('view')==='import'));
  if(path==='sources' && method==='POST') return upload(request,actor);
  if(path==='imports' && method==='POST') {
    const body=await request.json() as {hashes:string[]};
    const key=request.headers.get('idempotency-key');
    if(!validHashes(body.hashes)||!key||key.length>200) return json({error:'INVALID_IMPORT'},400);
    if(!await sourcesExist(body.hashes))return json({error:'SOURCE_NOT_FOUND'},404);
    return json(await createJob(body.hashes,key,actor),202);
  }
  const resume=path.match(/^imports\/([a-f0-9-]{36})\/resume$/);
  if(resume && method==='POST') {const result=await resumeImport(resume[1]);return json(result.body,result.status);}
  if(path==='rollback' && method==='POST') {
    return json(await rollbackSnapshot(await request.json(),actor));
  }
  if(path==='export' && method==='GET') {
    const current=await currentSnapshot();if(!current)return json({error:'NO_DATA'},404);
    await writeAudit('snapshot_exported',actor,current.id);
    return new Response(JSON.stringify({snapshotId:current.id,...current.data},null,2),{headers:{...noStore,'Content-Type':'application/json','Content-Disposition':`attachment; filename="ibkr-${current.data.period[1]}.json"`}});
  }
  const source=path.match(/^sources\/([a-f0-9]{64})$/);
  if(source&&method==='GET') {
    const object=await sourceDownload(source[1],actor);if(!object)return json({error:'NOT_FOUND'},404);
    return new Response(object.body,{headers:{...noStore,'Content-Type':'application/xml','Content-Disposition':`attachment; filename="ibkr-${source[1].slice(0,12)}.xml"`}});
  }
  return null;
}
export async function seedRoute(request:Request,url:URL):Promise<Response> {
    if(url.searchParams.get('action')==='status')return json({job:await seedJobStatus(url.searchParams.get('id'))});
    if(url.searchParams.get('action')==='commit') {
      const body=await request.json() as {hashes:string[];key:string};
      if(!validHashes(body.hashes)||!body.key||body.key.length>200)return json({error:'INVALID_INPUT'},400);
      return json(await createJob(body.hashes,body.key,'site_owner_service'),202);
    }
    return upload(request,'site_owner_service');
}
