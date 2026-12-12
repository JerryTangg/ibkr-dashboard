import test from 'node:test';
import assert from 'node:assert/strict';
import {secIssue, secReports} from '../backend/src/research/sec-reports';
import issuers from '../backend/src/research/sec-issuers.json';
import type {Instrument} from '../backend/src/watchlist/types';
import type {FinancialPeriod} from '../backend/src/research/types';

const stock:Instrument = {id:'NASDAQ:PDD',code:'PDD',venue:'NASDAQ',market:'US',name:'合成公司',currency:'USD'};
const annual:FinancialPeriod = {id:'2025-12-31:annual',end:'2025-12-31',start:'2025-01-01',mode:'annual',
  currency:'CNY',standard:'美国会计准则',label:'FY2025',values:{}};
const submissions = () => ({cik:'0001737806',tickers:['PDD'],filings:{recent:{
  form:['6-K','20-F'],reportDate:['2026-11-19','2025-12-31'],filingDate:['2026-11-19','2026-04-29'],
  accessionNumber:['0001234567-26-000002','0001234567-26-000001'],primaryDocument:['release.htm','annual.htm'],
}}});

test('known SEC issuers query submissions directly even when the SEC ticker directory is blocked',async t=>{
  const urls:string[] = [];
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    urls.push(url);
    return url.startsWith('https://www.sec.gov/') ? new Response('Rate threshold',{status:403}) : Response.json(submissions());
  });
  const result = await secReports(stock,annual);
  assert.deepEqual(urls,['https://data.sec.gov/submissions/CIK0001737806.json']);
  assert.equal(result.reports[0].title,'年度 20-F');
  assert.equal(result.reports[0].url,'https://www.sec.gov/Archives/edgar/data/1737806/000123456726000001/annual.htm');
  assert.deepEqual(result.issues,[]);
  const quarter = await secReports(stock,{...annual,id:'2026-09-30:quarterly',end:'2026-09-30',mode:'quarterly'});
  assert.deepEqual(quarter.reports,[]);
  assert.deepEqual(quarter.issues,[]);
});

test('SEC identifier metadata keeps class-share symbols and only contains valid CIK identifiers',()=>{
  assert.equal(issuers.source,'https://www.sec.gov/files/company_tickers.json');
  assert.equal(issuers.ciks['BRK.B'],'0001067983');
  assert.equal(issuers.ciks.MSFT,'0000789019');
  assert.ok(Object.values(issuers.ciks).every(cik=>/^\d{10}$/.test(cik) && Number(cik)>0));
});

test('unindexed and absent tickers retain the SEC directory lookup without borrowing another issuer',async t=>{
  const fresh = {...stock,code:'NEWSEC',id:'NASDAQ:NEWSEC'};
  const urls:string[] = [];
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    urls.push(url);
    if (url===issuers.source) return Response.json({0:{cik_str:1234567,ticker:'NEWSEC'}});
    return Response.json({...submissions(),cik:'0001234567',tickers:['NEWSEC']});
  });
  assert.equal((await secReports(fresh,annual)).reports.length,1);
  assert.deepEqual(urls,[issuers.source,'https://data.sec.gov/submissions/CIK0001234567.json']);
  assert.equal((await secReports({...fresh,code:'ABSENTSEC'},annual)).reports.length,0);
  assert.equal(urls.length,3);
});

test('SEC failures identify the directory or submissions stage and HTTP status without exposing response bodies',async t=>{
  for (const status of [403,429]) {
    t.mock.method(globalThis,'fetch',async ()=>new Response('private upstream detail',{status}));
    await assert.rejects(secReports(stock,annual),error=>{
      assert.ok(secIssue(error).includes('公司申报记录'));
      assert.ok(secIssue(error).includes('HTTP '+status));
      assert.ok(!secIssue(error).includes('private upstream detail'));
      return true;
    });
  }
  await assert.rejects(secReports({...stock,code:'NEWSEC'},annual),error=>{
    assert.ok(secIssue(error).includes('证券目录'));
    assert.ok(secIssue(error).includes('HTTP 429'));
    return true;
  });
});

test('invalid and timed-out SEC responses remain unavailable with a precise safe explanation',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>{throw new DOMException('private network detail','TimeoutError');});
  await assert.rejects(secReports(stock,annual),error=>{
    assert.ok(secIssue(error).includes('请求超时'));
    assert.ok(!secIssue(error).includes('private network detail'));
    return true;
  });
  t.mock.method(globalThis,'fetch',async ()=>new Response('<html>private response body</html>'));
  await assert.rejects(secReports(stock,annual),error=>{
    assert.ok(secIssue(error).includes('响应格式异常'));
    assert.ok(!secIssue(error).includes('private response body'));
    return true;
  });
  t.mock.method(globalThis,'fetch',async ()=>Response.json(null));
  await assert.rejects(secReports({...stock,code:'NEWSEC'},annual),error=>secIssue(error).includes('证券目录暂不可用（响应格式异常）'));
});

test('a changed ticker or CIK cannot attach a different company filing to the selected stock',async t=>{
  for (const basis of [{cik:'0001234567'},{tickers:['DIFFERENT']}]) {
    t.mock.method(globalThis,'fetch',async ()=>Response.json({...submissions(),...basis}));
    await assert.rejects(secReports(stock,annual),error=>secIssue(error).includes('标识不一致'));
  }
});

test('SEC filing columns and document identities must be consistent before producing a report URL',async t=>{
  for (const invalid of [{reportDate:['2025-12-31']},{accessionNumber:['valid','bad']},
    {primaryDocument:['release.htm','../other.htm']}]) {
    const data = submissions();
    Object.assign(data.filings.recent,invalid);
    t.mock.method(globalThis,'fetch',async ()=>Response.json(data));
    await assert.rejects(secReports(stock,annual),error=>secIssue(error).includes('响应格式异常'));
  }
});
test('historical reports read only bounded SEC filing segments covering the selected period and still require an exact report end',async t=>{
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    calls.push(url);
    if(url.endsWith('CIK0001737806.json'))return Response.json({...submissions(),filings:{recent:{...submissions().filings.recent,reportDate:['2026-11-19','2026-12-31']},files:[
      {name:'CIK0001737806-submissions-001.json',filingFrom:'2025-01-01',filingTo:'2026-04-30'},
      {name:'CIK0001737806-submissions-002.json',filingFrom:'2020-01-01',filingTo:'2024-12-31'},
    ]}});
    return Response.json(submissions().filings.recent);
  });
  const result=await secReports(stock,annual);
  assert.equal(result.reports[0].title,'年度 20-F');
  assert.equal(calls.length,2);assert.ok(calls[1].endsWith('submissions-001.json'));
  assert.equal((await secReports(stock,{...annual,end:'2025-09-30'})).reports.length,0);
});
