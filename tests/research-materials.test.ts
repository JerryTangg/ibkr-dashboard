import test from 'node:test';
import assert from 'node:assert/strict';
import {directories, materials, pdd} from '../backend/src/research/materials';
import type {FinancialPeriod} from '../backend/src/research/types';
import type {Instrument} from '../backend/src/watchlist/types';

const root = 'https://investor.pddholdings.com';
const stock: Instrument = {id:'NASDAQ:PDD',code:'PDD',venue:'NASDAQ',name:'合成公司',currency:'USD',market:'US'};
const period = (end:string): FinancialPeriod => ({id:end+':quarterly',end,start:end.slice(0,4)+'-01-01',
  mode:'quarterly',label:end,currency:'CNY',standard:'美国会计准则',values:{}});
const directory = `<h4 class="qrYear">2026</h4><h5>Q3 Earnings</h5>
  <a href="/static-files/new-q3">Earnings Release</a>
  <a href="/events/event-details/new-q3">Webcast</a>
  <h4 class="qrYear">2025</h4><h5>Q4 Earnings</h5>
  <a href="/static-files/q4">Earnings Release</a>
  <a href="/events/event-details/q4">Webcast</a>
  <h5>Q3 Earnings</h5>
  <a href="/static-files/old-q3">Earnings Release</a>
  <a href="/events/event-details/old-q3">Webcast</a>`;
const annual = `<a href="/static-files/next-annual">2026 Annual Report</a>
  <a href="/static-files/annual">2025 Annual Report</a>`;

test('PDD matches the exact year and quarter in the official directory and includes its IR fallback',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response(directory));
  for (const [end,key] of [['2026-09-30','new-q3'],['2025-09-30','old-q3']]) {
    const result = await pdd(period(end));
    assert.deepEqual(result.reports.map(report=>report.url),[root+'/static-files/'+key]);
    assert.deepEqual(result.meetings[0].materials.map(item=>item.url),[root+'/events/event-details/'+key]);
    assert.equal(result.reports[0].format,'PDF');
    assert.deepEqual(result.issues,[]);
  }
  assert.ok(directories(stock).some(item=>item.url===root+'/financial-information/quarterly-results'));
});

test('PDD Q4 and annual selections include matching earnings, annual report and call without taking another year',async t=>{
  t.mock.method(globalThis,'fetch',async (url:string)=>new Response(url.endsWith('annual-reports') ? annual : directory));
  for (const mode of ['quarterly','annual'] as const) {
    const selected = {...period('2025-12-31'),mode};
    const result = await pdd(selected);
    assert.deepEqual(result.reports.map(report=>report.url),[root+'/static-files/q4',root+'/static-files/annual']);
    assert.equal(result.reports[1].title,'年度报告 20-F');
    assert.equal(result.meetings[0].materials[0].url,root+'/events/event-details/q4');
  }
});

test('an absent PDD quarter does not borrow a different period or an unsafe source link',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response(directory));
  assert.deepEqual((await pdd(period('2024-09-30'))).reports,[]);
  assert.deepEqual((await pdd(period('2024-09-30'))).meetings,[]);
  const invalid = await pdd(period('2025-11-30'));
  assert.deepEqual(invalid.reports,[]);
  t.mock.method(globalThis,'fetch',async ()=>new Response(`<h4>2025</h4><h5>Q3 Earnings</h5>
    <a href="javascript:bad()">Earnings Release</a><a href="https://other.example/static-files/a">Earnings Release</a>`));
  assert.deepEqual((await pdd(period('2025-09-30'))).reports,[]);
});

test('PDD keeps available official materials when SEC or the annual directory fails',async t=>{
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    if (url.startsWith('https://data.sec.gov/')) return new Response('Unavailable',{status:403});
    if (url.endsWith('annual-reports')) return new Response('Unavailable',{status:503});
    return new Response(directory);
  });
  const result = await materials(stock,period('2025-12-31'));
  assert.deepEqual(result.reports.map(report=>report.url),[root+'/static-files/q4']);
  assert.equal(result.meetings[0].materials[0].url,root+'/events/event-details/q4');
  assert.ok(result.issues.some(issue=>issue.includes('SEC')));
  assert.ok(result.issues.some(issue=>issue.includes('申报记录') && issue.includes('HTTP 403')));
  assert.ok(result.issues.some(issue=>issue.includes('年度报告')));
});

test('PDD annual reports remain available when its quarterly directory fails',async t=>{
  t.mock.method(globalThis,'fetch',async (url:string)=>url.endsWith('annual-reports')
    ? new Response(annual) : new Response('Unavailable',{status:503}));
  const result = await pdd({...period('2025-12-31'),mode:'annual'});
  assert.deepEqual(result.reports.map(report=>report.url),[root+'/static-files/annual']);
  assert.equal(result.meetings.length,0);
  assert.ok(result.issues.some(issue=>issue.includes('电话会')));
});

test('a blocked SEC ticker directory cannot hide the PDD 20-F or leave a false source warning',async t=>{
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    if (url.startsWith('https://www.sec.gov/')) return new Response('Rate threshold',{status:403});
    if (url.startsWith('https://data.sec.gov/')) return Response.json({cik:'0001737806',tickers:['PDD'],filings:{recent:{
      form:['20-F'],reportDate:['2025-12-31'],accessionNumber:['0001234567-26-000001'],primaryDocument:['annual.htm'],filingDate:['2026-04-29'],
    }}});
    return new Response(url.endsWith('annual-reports') ? annual : directory);
  });
  const result = await materials(stock,period('2025-12-31'));
  assert.equal(result.reports.length,3);
  assert.equal(result.reports[0].source,'美国 SEC');
  assert.equal(result.meetings.length,1);
  assert.deepEqual(result.issues,[]);
});
