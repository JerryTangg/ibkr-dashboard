import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchLatestDisclosure, latestCandidate, type DisclosureCandidate} from '../backend/src/research/disclosures';
import {sortDisclosures} from '../frontend/src/modules/watchlist/disclosures';
import type {LatestDisclosure} from '../backend/src/research/types';
import type {WatchItem} from '../backend/src/watchlist/types';

const candidate=(published:string|undefined,kind:'report'|'earnings',url:string,order=0):DisclosureCandidate=>({kind,order,
  material:{title:'合成公告',source:'合成官方响应',url,published}});
test('disclosures require actual valid publication dates, prefer formal reports on the same day, and deduplicate deterministically',()=>{
  const values=[candidate(undefined,'report','https://example.test/no-date'),candidate('2025-02-30','report','https://example.test/bad-date'),
    candidate('2027-01-01','report','https://example.test/future'),candidate('2025-11-13','earnings','https://example.test/release'),
    candidate('2025-11-13','report','https://example.test/report',2),candidate('2025-11-13','report','https://example.test/second-report',3),
    candidate('2025-12-01','report','http://example.test/unsafe')];
  assert.equal(latestCandidate(values,'2026-12-11')?.material.url,'https://example.test/report');
  assert.equal(latestCandidate([...values,values[4]],'2026-12-11')?.material.url,'https://example.test/report');
});
test('HK official results verify each listing code, exclude financial forecasts and monthly returns, and retain the exchange publication date',async t=>{
  const stock={id:'HK:00700',code:'00700',market:'HK' as const,venue:'HK',name:'合成公司',currency:'HKD'};
  t.mock.method(globalThis,'fetch',async (url:string)=>url.includes('activestock')?Response.json([{i:11,c:'00700'},{i:12,c:'80700'}]):
    Response.json({result:JSON.stringify([
      {STOCK_CODE:'00700',TITLE:'股份發行人月報表',LONG_TEXT:'月報表',DATE_TIME:'04/12/2026 18:22',FILE_LINK:'/listedco/monthly.pdf'},
      {STOCK_CODE:'00700',TITLE:'盈利警告',LONG_TEXT:'季度業績',DATE_TIME:'20/11/2026 16:30',FILE_LINK:'/listedco/forecast.pdf'},
      {STOCK_CODE:'00700',TITLE:'第三季度業績公佈',LONG_TEXT:'季度業績',DATE_TIME:'18/11/2026 16:30',FILE_LINK:'/listedco/q3.pdf'},
      {STOCK_CODE:'09988',TITLE:'年度報告',DATE_TIME:'21/11/2026 16:30',FILE_LINK:'/listedco/wrong-company.pdf'},
    ])}));
  const result=await fetchLatestDisclosure(stock);
  assert.equal(result.material?.published,'2026-11-18');assert.equal(result.kind,'earnings');
  assert.equal(result.material?.url,'https://www1.hkexnews.hk/listedco/q3.pdf');
  assert.equal((await fetchLatestDisclosure({...stock,id:'HK:80700',code:'80700'})).status,'empty');
});
test('disclosure sorting always puts missing dates last, preserves original order on ties and supports returning to list order',()=>{
  const items=['A','B','C','D'].map(id=>({id})) as WatchItem[];
  const data=Object.fromEntries([['A',null],['B','2025-11-13'],['C','2025-10-30'],['D','2025-11-13']].map(([id,date])=>[id,
    {id,material:date?{title:'合成公告',source:'合成来源',url:'https://example.test/'+id,published:date}:null}])) as Record<string,LatestDisclosure>;
  assert.deepEqual(sortDisclosures(items,data,-1).map(i=>i.id),['B','D','C','A']);
  assert.deepEqual(sortDisclosures(items,data,1).map(i=>i.id),['C','B','D','A']);
  assert.deepEqual(sortDisclosures(items,data,0).map(i=>i.id),['A','B','C','D']);
});
