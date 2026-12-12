import test from 'node:test';
import assert from 'node:assert/strict';
import {attachIndicators} from '../backend/src/research/indicators';
import {microsoft} from '../backend/src/research/materials';
import type {FinancialMode, FinancialPeriod} from '../backend/src/research/types';
import type {Instrument} from '../backend/src/watchlist/types';

const us: Instrument = {id:'NASDAQ:TEST',code:'TEST',venue:'NASDAQ',name:'合成公司',currency:'USD',market:'US'};
const cn: Instrument = {id:'SH:600001',code:'600001',venue:'SH',name:'合成公司',currency:'CNY',market:'CN'};
function period(start:string,end:string,mode:FinancialMode,fields:Record<string,number>,currency='USD'):FinancialPeriod {
  return {id:end+':'+mode,label:end,start,end,mode,currency,standard:'合成准则',
    values:Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,{value:String(value),yoy:null,derived:false}]))};
}

test('profitability uses period opening parent equity, raw percentage-point changes, and the correct cash sign',()=>{
  const opening=period('2022-01-01','2022-12-31','annual',{parentEquity:100});
  const prior=period('2023-01-01','2023-12-31','annual',{gross:-2,revenue:100,parent:12,parentEquity:140,assets:240});
  const current=period('2024-01-01','2024-12-31','annual',{gross:72,revenue:200,parent:19,parentEquity:240,equity:900,profit:25,
    assets:260,operatingCash:40,capex:-12,currentAssets:30,currentLiabilities:0});
  attachIndicators(us,[opening,prior,current],[]);
  const v=current.indicatorValues!;
  assert.equal(v.grossMargin.value,'36');
  assert.equal(v.grossMargin.change,'38.00');
  assert.equal(v.roe.value,'10');
  assert.equal(v.roe.change,'0.00');
  assert.equal(v.roe.inputs?.[1].value,'140');
  assert.equal(v.roa.value,'10');
  assert.equal(v.freeCash.value,'28');
  assert.equal(v.currentRatio.value,null);
  assert.equal(v.revenueGrowth.value,'100');
});

test('missing opening balance, mixed currency, or nonpositive equity cannot create an ROE',()=>{
  const opening=period('2023-10-01','2023-12-31','quarterly',{parentEquity:50},'HKD');
  const current=period('2024-01-01','2024-03-31','quarterly',{parent:15,parentEquity:100,gross:0,revenue:60});
  attachIndicators(us,[opening,current],[]);
  assert.equal(current.indicatorValues?.roe.value,null);
  assert.equal(current.indicatorValues?.grossMargin.value,'0');
  assert.equal(current.indicatorValues?.grossMargin.change,null);
  opening.currency='USD'; opening.values.parentEquity.value='-10';
  attachIndicators(us,[opening,current],[]);
  assert.equal(current.indicatorValues?.roe.value,null);
  const wrongPeriod=period('2024-01-01','2024-09-30','cumulative',{revenue:50});
  const later=period('2025-07-01','2025-09-30','quarterly',{revenue:100});
  attachIndicators(us,[wrongPeriod,later],[]);
  assert.equal(later.indicatorValues?.revenueGrowth.value,null);
});

test('mainland weighted YTD return cannot be used as standalone Q3 or mixed with parent-equity ROE',()=>{
  const q=period('2025-07-01','2025-09-30','quarterly',{cost:30,revenue:50,capex:4,operatingCash:10},'CNY');
  const ytd=period('2025-01-01','2025-09-30','cumulative',{cost:60,revenue:200},'CNY');
  attachIndicators(cn,[q,ytd],[{REPORT_DATE:q.end,CURRENCY:'CNY',REPORT_TYPE:'三季报',ROEJQ:24.64,NET_INTEREST_MARGIN:null}]);
  assert.equal(q.indicatorValues?.weightedRoe.value,null);
  assert.equal(ytd.indicatorValues?.weightedRoe.value,'24.64');
  assert.equal(ytd.indicatorValues?.roe.value,null);
  assert.equal(q.indicatorValues?.grossMargin.value,'40');
  assert.equal(q.indicatorValues?.freeCash.value,'6');
});

test('Microsoft annual and interim periods open the release and call for the matching fiscal quarter',async t=>{
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    if (url.endsWith('/press-release-webcast')) {
      const match=/fy-(\d{4})-(q[1-4])\//.exec(url)!;
      return new Response('Earnings Release FY'+match[1].slice(-2)+' '+match[2].toUpperCase());
    }
    return new Response('Earnings Conference Call');
  });
  for (const [end,mode,label,target] of [
    ['2025-06-30','annual','FY2025','2025-q4'],
    ['2024-09-30','quarterly','FY2025 Q1','2025-q1'],
    ['2025-03-31','cumulative','FY2025 前三季','2025-q3'],
  ] as const) {
    const docs=await microsoft({...period('2024-07-01',end,mode,{}),label});
    assert.ok(docs.reports[0].url.includes('/earnings/fy-'+target+'/'));
    assert.ok(docs.meetings[0].materials[0].url.endsWith('earnings-fy-'+target));
  }
});

test('Microsoft questions share a transcript unless the exact speaker block has a verified anchor',async t=>{
  const release='Earnings Release FY25 Q4';
  t.mock.method(globalThis,'fetch',async (url:string)=>new Response(url.endsWith('press-release-webcast')?release:
    '<h1>Earnings Conference Call</h1><p>Wednesday July 30, 2025</p><p>KEITH WEISS, Morgan Stanley: Question</p><p id="question-mark">MARK MOERDLER, Bernstein: Question</p>'));
  const result=await microsoft(period('2024-07-01','2025-06-30','annual',{}));
  const meeting=result.meetings[0];
  assert.equal(meeting.date,'2025-07-30');
  assert.deepEqual(meeting.questions?.[0],{speaker:'Keith Weiss',firm:'Morgan Stanley'});
  assert.equal(meeting.questions?.[1].verifiedAnchor,true);
  assert.match(meeting.questions![1].url!,/#question-mark$/);
  assert.equal(meeting.materials.filter(m=>m.title.includes('文字稿')).length,1);
});
