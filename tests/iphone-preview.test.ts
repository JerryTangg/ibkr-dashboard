import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {servePreviewApi} from '../ios/Preview/api';
import {asOf, cash, overview, performance, snapshotId, trades} from '../ios/Preview/ledger';
import type {ReportMatch} from '../backend/src/reports-match';
import type {ReportRowsPage} from '../backend/src/reports';
import type {Research,PeriodMaterials,RevenueSegments} from '../backend/src/research/types';
import type {MarketView} from '../backend/src/market';

// The local preview has no dependency on a running broker, web server or account.
async function read(path:string, method='GET') {
  const url = new URL(path, 'http://127.0.0.1:5286');
  let status=0, body='', mime='';
  const response={
    setHeader(){},
    writeHead(code:number, headers:Record<string,string>) {status=code; mime=headers['Content-Type'];},
    end(text:string) {body=text;},
  };
  await servePreviewApi({method,headers:{}} as IncomingMessage,response as unknown as ServerResponse,
    decodeURIComponent(url.pathname),url.searchParams);
  return {status,body,mime};
}
async function get<T>(path:string):Promise<T> {
  const result=await read(path);
  assert.equal(result.status,200);
  assert.match(result.mime,/application\/json/);
  return JSON.parse(result.body);
}

test('preview reports match only the selected snapshot, interval and job',async()=>{
  for(const period of ['all','1m','3m','6m','1y'] as const) {
    const chart=performance(period,'twr');
    assert.deepEqual(chart.reportRanges.nav,chart.reportRanges.return);
    const query=new URLSearchParams({...chart.reportRanges.return,snapshot:snapshotId});
    const lookup=()=>get<ReportMatch>('/api/v1/reports/match?'+query);
    const {match,status}=await lookup();
    assert.equal(status,'matched');
    assert.ok(match);
    const {job,report}=match;
    assert.deepEqual(report.requested,chart.reportRanges.return);
    assert.equal(report.overview.issue,null);
    assert.equal(Number(report.overview.ending),Number(overview.latest.nav));
    assert.equal(Number(report.overview.twr).toFixed(2),Number(chart.points.at(-1)?.account).toFixed(2));
    assert.equal(report.requested.to,asOf);
    query.set('job',job.id+'-other');
    assert.equal((await lookup()).match,null);
    query.delete('job');
    query.set('snapshot','earlier');
    assert.equal((await lookup()).status,'source-mismatch');
  }
});

test('preview archive filters transactions and provides only its corresponding synthetic XML',async()=>{
  const list=await get<{jobs:{id:string;contentHash:string}[];configured:boolean}>('/api/v1/reports?page=1');
  assert.equal(list.configured,false);
  assert.equal(list.jobs.length,3);
  const {id,contentHash}=list.jobs[0];
  const page=await get<ReportRowsPage>('/api/v1/reports/'+id+'/rows?section=trades&currency=HKD');
  assert.equal(page.total,1);
  assert.equal(page.rows[0].fields.tradeID,trades.find(t=>t.currency==='HKD')?.tradeID);
  const {body,mime}=await read('/api/v1/sources/'+contentHash);
  assert.match(mime,/application\/xml/);
  assert.match(body,/SYNTHETIC-DEMO/);
  assert.equal(createHash('sha256').update(body).digest('hex'),contentHash);
  assert.equal((await read('/api/v1/sources/unknown')).status,404);
  assert.equal((await read('/api/v1/reports','POST')).status,403);
});

test('preview cash is ordered by transaction date and retains the original settlement date',()=>{
  const {rows}=cash(new URLSearchParams());
  assert.deepEqual(rows.map(r=>r.date),trades.map(t=>t.reportDate).sort().reverse());
  for(const row of rows) {
    const trade=trades.find(t=>t.tradeID===row.transactionID);
    assert.ok(trade?.settleDateTarget);
    assert.equal(row.settleDate,trade.settleDateTarget);
  }
  const hkd=cash(new URLSearchParams({currency:'HKD'}));
  assert.equal(hkd.total,1);
  assert.equal(hkd.rows[0].currency,'HKD');
});

test('preview connections expose no live collector, account, credential or write path',async()=>{
  const view=await get<MarketView>('/api/v1/market');
  assert.equal(view.snapshotId,snapshotId);
  assert.equal(view.collectorConnected,false);
  assert.equal(view.providers.futu.connected,false);
  assert.ok(view.positions.length>0 && view.positions.every(p=>p.price===null));
  assert.deepEqual(await get('/api/v1/connection'),{configured:false,encryptionReady:false,tokenMask:null,queryId:null,expiresAt:null,jobs:[]});
  assert.equal((await read('/api/v1/connection','POST')).status,404);
});

test('preview statements, revenue components and local meeting text share the chosen fiscal period',async()=>{
  const root='/api/v1/research/NASDAQ%3AAAPL';
  const stock=await get<Research>(root);
  assert.match(stock.instrument.name,/模拟/);
  assert.ok(stock.periods.length>1);
  for(const period of stock.periods){
    const suffix='?period='+encodeURIComponent(period.id);
    const segments=await get<RevenueSegments>(root+'/segments'+suffix);
    assert.equal(segments.period.id,period.id);
    assert.equal(segments.rows.reduce((sum,row)=>sum+Number(row.share),0),100);
    assert.equal(segments.denominator.value,period.values.revenue.value);
    const materials=await get<PeriodMaterials>(root+'/materials'+suffix);
    assert.equal(materials.end,period.end);
    const url=materials.meetings[0].materials[0].url;
    assert.equal(url,root+'/preview-document'+suffix);
    const doc=await read(url);
    assert.match(doc.mime,/text\/plain/);
    assert.ok(doc.body.includes(period.label) && doc.body.includes('虚构示例'));
  }
  assert.equal((await read(root+'/materials?period=missing')).status,404);
});
