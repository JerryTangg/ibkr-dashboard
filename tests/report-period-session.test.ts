import test from 'node:test';
import assert from 'node:assert/strict';
import type {ReportMatch} from '../backend/src/reports-match';
import type {PublicReportJob} from '../backend/src/reports-store';
import type {ReportMetadata} from '../backend/src/reports';
import {createPeriodSession, type PeriodState} from '../frontend/src/modules/reports/period-session';
import {chartReportHref, chartReturnHref, parseChartEntry, reportSettingsHref, reportSettingsReturn, type ChartReportEntry} from '../frontend/src/modules/reports/chart-entry';
import type {reportApi} from '../frontend/src/modules/reports/api';

const range = {from:'20261109',to:'20261209'};
const job = (status: PublicReportJob['status'] = 'ready', id = 'selected'): PublicReportJob => ({...range, id, status, stage:'合成状态', createdAt:'2026-12-09T00:00:00Z', updatedAt:'2026-12-09T00:00:00Z', error:null, contentHash:'a'.repeat(64), pollAfterMs:250});
const report = (): ReportMetadata => ({requested:range, hash:'a'.repeat(64)} as ReportMetadata);
const result = (status: ReportMatch['status'] = 'matched'): ReportMatch => ({requested:range, configured:true, latestDate:'20261209', status, match:status === 'matched' ? {job:job(),report:report()} : null, task:status === 'pending' ? job('waiting') : null});
const deferred = <T>() => {let resolve!: (value:T) => void; let reject!: (error:Error) => void; const promise = new Promise<T>((a,b) => {resolve=a;reject=b;}); return {promise,resolve,reject};};
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test('chart URLs preserve actual dates, all options and safe settings return without a 365-day read limit', () => {
  const entry: ChartReportEntry = {...range, period:'1m',method:'mwr',metric:'nav',visible:{SPY:false,QQQ:true},snapshot:'synthetic-v1',returnId:'a'.repeat(36)};
  assert.deepEqual(parseChartEntry(chartReportHref(entry).slice('/reports'.length)),entry);
  assert.deepEqual(parseChartEntry(chartReturnHref(entry).slice(1)),entry);
  const settings = reportSettingsHref(entry);
  assert.equal(reportSettingsReturn(settings.slice('/data'.length).split('#')[0]), chartReportHref(entry));
  assert.equal(reportSettingsReturn('?returnTo=https://evil.test'),null);
  assert.equal(reportSettingsReturn('?returnTo=//evil.test/reports'),null);
  assert.equal(parseChartEntry(chartReportHref({...entry,from:'20260230'}).slice('/reports'.length)),null);
  assert.equal(parseChartEntry('?via=chart'),null);
  assert.ok(parseChartEntry(chartReportHref({...entry,from:'20240101'}).slice('/reports'.length)));
});

test('matching and refresh only read the fixed interval and ignore ordinary restoration state', async () => {
  const calls:string[] = [], states:PeriodState[] = [];
  const session = createPeriodSession({...range, other:'not-a-request-field'} as typeof range, s => states.push(s), {api:(async (path, init) => {calls.push((init?.method || 'GET')+path); return result();}) as typeof reportApi});
  await session.lookup(); await session.lookup();
  assert.equal(states.at(-1)?.current?.job.id,'selected');
  assert.deepEqual(calls,['GET/match?from=20261109&to=20261209','GET/match?from=20261109&to=20261209']);
  session.stop();
});

test('chart snapshot identity is sent on initial matching and completion verification', async () => {
  const calls: string[] = [];
  const session = createPeriodSession({...range, snapshot: 'chart-v1'}, () => {}, {api: (async (path = '') => {
    calls.push(path);
    return path.includes('&job=') ? result() : path.startsWith('/match') ? result('pending') : {job: job(), report: report()};
  }) as typeof reportApi, wait: async () => {}});
  await session.lookup(); await flush(); await flush();
  assert.ok(calls[0].includes('snapshot=chart-v1'));
  assert.ok(calls[2].includes('snapshot=chart-v1&job=selected'));
  session.stop();
});

test('missing and unconfigured intervals never POST; only explicit fetching creates a request', async () => {
  const calls:{path:string;init?:RequestInit}[] = [], states:PeriodState[] = [], post = deferred<PublicReportJob>();
  const api = (async (path:string,init?:RequestInit) => {calls.push({path,init}); return init?.method === 'POST' ? post.promise : result('missing');}) as typeof reportApi;
  const session = createPeriodSession(range,s => states.push(s),{api,requestKey:()=>'stable-key'});
  await session.lookup(); assert.equal(calls.length,1); assert.equal(states.at(-1)?.current,null);
  const first=session.request(); await session.request(); assert.equal(calls.filter(c=>c.init?.method==='POST').length,1);
  assert.deepEqual(JSON.parse(calls[1].init!.body as string),{...range,refresh:false});
  assert.equal(new Headers(calls[1].init?.headers).get('Idempotency-Key'),'stable-key');
  post.resolve(job('failed')); await first; session.stop();
  const disconnected = createPeriodSession(range,()=>{}, {api:(async()=>({...result('missing'),configured:false})) as typeof reportApi});
  await disconnected.lookup(); await disconnected.request(); disconnected.stop();
  assert.equal(calls.length,2);
});

test('lookup errors stay distinct from missing; obsolete lookup and POST responses cannot reopen a stopped page', async () => {
  const slow = deferred<ReportMatch>(), states:PeriodState[] = [];
  let count=0;
  const session = createPeriodSession(range,s => states.push(s), {api:(async()=> ++count === 1 ? slow.promise : result('missing')) as typeof reportApi});
  const old = session.lookup(); await session.lookup(); slow.resolve(result()); await old;
  assert.equal(states.at(-1)?.current,null); assert.equal(states.at(-1)?.lookup?.status,'missing');
  session.stop();
  const failed = createPeriodSession(range,s=>states.push(s),{api:(async()=>{throw Error('Synthetic lookup 503');}) as typeof reportApi});
  await failed.lookup(); assert.equal(states.at(-1)?.lookup,null); assert.match(states.at(-1)!.error,/503/); failed.stop();
  const late = deferred<PublicReportJob>(), seen:PeriodState[] = [];
  const request = createPeriodSession(range,s=>seen.push(s),{api:(async(_path,init)=>init?.method==='POST'?late.promise:result('missing')) as typeof reportApi});
  await request.lookup(); const pending=request.request(); const before=seen.length; request.stop(); late.resolve(job()); await pending; await flush();
  assert.equal(seen.length,before);
});

test('existing task completion is fenced by selection and interval, and polling cancels on leave', async () => {
  const gate = deferred<void>(), states:PeriodState[] = [], paths:string[] = [];
  const session = createPeriodSession(range,s=>states.push(s),{api:(async(path='')=>{paths.push(path);return path.includes('&job=') ? result() : path.startsWith('/match') ? result('pending') : {job:job(),report:report()};}) as typeof reportApi,wait:()=>gate.promise});
  await session.lookup(); assert.equal(paths.length,1); gate.resolve(); await flush();
  assert.equal(states.at(-1)?.current?.job.id,'selected'); assert.equal(paths.length,3); assert.ok(paths[2].endsWith('&job=selected')); session.stop();
  const late = deferred<{job:PublicReportJob;report:ReportMetadata}>(), old:PeriodState[] = [];
  const waiting = createPeriodSession(range,s=>old.push(s),{api:(async(path='')=>path.startsWith('/match')?result('pending'):late.promise) as typeof reportApi,wait:async()=>{}});
  await waiting.lookup(); await flush(); const before=old.length; waiting.stop(); late.resolve({job:job(),report:report()}); await flush(); assert.equal(old.length,before);
  const wrong:PeriodState[] = [];
  const mismatched = createPeriodSession(range,s=>wrong.push(s),{api:(async(path='')=>path.startsWith('/match')?result('pending'):{job:{...job(),from:'20261101'},report:report()}) as typeof reportApi,wait:async()=>{}});
  await mismatched.lookup(); await flush(); assert.equal(wrong.at(-1)?.current,null); assert.match(wrong.at(-1)!.error,/期间不一致/); mismatched.stop();
});

test('a completed wrong-account task stops after one read-only identity check without displaying or refetching it', async () => {
  const states:PeriodState[] = [], calls:string[] = [];
  const session=createPeriodSession(range,s=>states.push(s),{api:(async(path='',init)=>{
    calls.push((init?.method||'GET')+path);
    if(path.includes('&job='))return result('source-mismatch');
    return path.startsWith('/match')?result('pending'):{job:job(),report:report()};
  }) as typeof reportApi,wait:async()=>{}});
  await session.lookup();await flush();await flush();
  assert.equal(states.at(-1)?.current,null);assert.equal(states.at(-1)?.lookup?.status,'source-mismatch');
  assert.equal(states.at(-1)?.stopped,true);assert.equal(states.at(-1)?.verifying,false);assert.match(states.at(-1)!.error,/账户或来源/);
  assert.equal(calls.length,3);assert.ok(calls.every(c=>c.startsWith('GET')));session.stop();
});

test('manual idempotent ready-job reuse must verify that exact archive; a late verification cannot replace a new selection', async () => {
  for(const accepted of [true,false]) {
    const states:PeriodState[] = [], calls:string[] = [], verification=deferred<ReportMatch>();
    const session=createPeriodSession(range,s=>states.push(s),{api:(async(path='',init)=>{
      calls.push((init?.method||'GET')+path);
      if(path.includes('&job='))return verification.promise;
      if(init?.method==='POST')return job(); // Existing same-range pointer is reused.
      return path.startsWith('/match')?result('missing'):{job:job(),report:report()};
    }) as typeof reportApi});
    await session.lookup();await session.request();await flush();assert.equal(states.at(-1)?.current,null);assert.equal(states.at(-1)?.verifying,true);
    await session.request();assert.equal(calls.filter(c=>c.startsWith('POST')).length,1);
    verification.resolve(accepted?result():result('source-mismatch'));await flush();
    assert.equal(!!states.at(-1)?.current,accepted);assert.equal(states.at(-1)?.verifying,false);assert.equal(calls.length,4);session.stop();
  }
  const verification=deferred<ReportMatch>(),states:PeriodState[]=[];
  const session=createPeriodSession(range,s=>states.push(s),{api:(async(path='')=>path.includes('&job=')?verification.promise:path.startsWith('/match')?result('pending'):{job:job(),report:report()}) as typeof reportApi,wait:async()=>{}});
  await session.lookup();await flush();const before=states.length;session.stop();verification.resolve(result());await flush();assert.equal(states.length,before);
});

test('network retries reuse their idempotency key while range limits still allow reading an archive', async () => {
  const keys:string[] = [], states:PeriodState[] = [];
  const session = createPeriodSession(range,s=>states.push(s),{api:(async(_path,init)=>{if(init?.method==='POST'){keys.push(new Headers(init.headers).get('Idempotency-Key')!);throw Error('lost response');}return result('missing');}) as typeof reportApi,requestKey:()=>String(Math.random())});
  await session.lookup(); await session.request(); await session.request(); assert.equal(keys.length,2); assert.equal(keys[0],keys[1]); session.stop();
  let posts=0;
  const longRange={from:'20240101',to:range.to}, matched=result(); matched.requested=longRange; matched.match!.job={...job(),...longRange}; matched.match!.report={...report(),requested:longRange};
  const long=createPeriodSession(longRange,s=>states.push(s),{api:(async(_path,init)=>{if(init?.method==='POST')posts++;return matched;}) as typeof reportApi});
  await long.lookup(); assert.ok(states.at(-1)?.current?.report); await long.request(true); assert.equal(posts,0); assert.match(states.at(-1)!.error,/365/); long.stop();
});
