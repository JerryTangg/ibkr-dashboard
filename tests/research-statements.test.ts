import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTencent} from '../backend/src/research/tencent-statements';
import {parseMicrosoft} from '../backend/src/research/microsoft-statements';
import {parseMoutai} from '../backend/src/research/moutai-segments';
import {mergeIssuerStatements,compareSegments} from '../backend/src/research/statement-model';
import {statementWindow} from '../backend/src/research/periods';
import {normalizeFinancials} from '../backend/src/research/financials';
import {findInstrument} from '../backend/src/watchlist/catalog';
import {syntheticTencentPages,syntheticMicrosoftHtml,syntheticMoutaiPages,syntheticStatementPdf} from './fixtures/statements';
import {pdfPages} from '../backend/src/research/official-roe';
import type {Research} from '../backend/src/research/types';
const tencent=findInstrument('HK:00700')!,msft=findInstrument('NASDAQ:MSFT')!,mt=findInstrument('SH:600519')!;
const doc={report:{title:'Synthetic issuer disclosure',url:'https://example.test/source.pdf',source:'Synthetic'},hash:'synthetic-hash',checkedAt:'2031-11-01T00:00:00Z',pages:syntheticTencentPages()};

test('issuer statements keep signed expense cells, diluted IFRS EPS, exact periods, original units and segment precision',async()=>{
  const parsed=parseTencent(tencent,'2031-09-30',{...doc,pages:await pdfPages(syntheticStatementPdf(doc.pages))});
  const values=parsed.cells.filter(c=>c.period.end==='2031-09-30');
  assert.equal(values.find(c=>c.metric==='cost')!.value,'60000000');
  assert.equal(values.find(c=>c.metric==='cost')!.source.rawValue,'-60');
  assert.equal(values.find(c=>c.metric==='cost')!.source.direction,'expense');
  assert.equal(values.find(c=>c.metric==='eps')!.value,'1.25');
  assert.equal(values.find(c=>c.metric==='eps')!.source.unit,'人民币元/股');
  assert.ok(values.every(c=>c.source.documentHash==='synthetic-hash'&&c.source.standard==='国际财务报告准则'));
  assert.equal(parsed.segments[0].rows.length,4);assert.equal(parsed.segments[0].rows[0].share,'30');
  assert.equal(parsed.segments[0].rows[1].yoy,'33');assert.equal(parsed.segments[0].denominator.yoy,'25.00');
});
test('issuer parsing rejects wrong identities, periods, units, gross mismatches and mixed cumulative columns',()=>{
  assert.throws(()=>parseTencent({...tencent,code:'09988'},'2031-09-30',doc),/IDENTITY/);
  assert.throws(()=>parseTencent(tencent,'2030-09-30',doc),/PERIOD/);
  assert.throws(()=>parseTencent(tencent,'2031-09-30',{...doc,pages:syntheticTencentPages(2031,'(60)','41')}),/RECONCILIATION/);
  const noUnit=structuredClone(doc);noUnit.pages.forEach(p=>p.items=p.items.filter(i=>!i.text.includes('人民幣百萬元')));
  assert.throws(()=>parseTencent(tencent,'2031-09-30',noUnit),/LAYOUT/);
  const ytd=structuredClone(doc);ytd.pages.forEach(p=>p.items.forEach(i=>{if(i.text==='截至下列日期止三個月')i.text='截至下列日期止九個月';}));
  assert.ok(parseTencent(tencent,'2031-09-30',ytd).cells.every(c=>c.period.mode==='cumulative'));
  const negative=parseTencent(tencent,'2031-09-30',{...doc,pages:syntheticTencentPages(2031,'20','120')});
  assert.equal(negative.cells.find(c=>c.metric==='cost')!.value,'-20000000');
});
test('Microsoft uses its fiscal calendar and consolidated denominator, excludes basic/share-count cells, and marks instant vs flow',()=>{
  const parsed=parseMicrosoft(msft,'2031-09-30',{...doc,pages:[],html:syntheticMicrosoftHtml()});
  assert.equal(parsed.cells.find(c=>c.metric==='eps')!.value,'1.25');
  const assets=parsed.cells.find(c=>c.metric==='assets')!;assert.equal(assets.source.mode,'instant');assert.equal(assets.source.start,assets.source.end);
  const cash=parsed.cells.find(c=>c.metric==='operatingCash')!;assert.equal(cash.period.start,'2031-07-01');assert.equal(cash.period.label,'FY2032 Q1');
  const segment=parsed.segments[0];assert.equal(segment.rows.length,3);assert.equal(segment.denominator.value,'150000000');assert.equal(segment.rows[0].share,'46.67');
  assert.throws(()=>parseMicrosoft(msft,'2030-09-30',{...doc,pages:[],html:syntheticMicrosoftHtml()}),/PERIOD/);
  assert.throws(()=>parseMicrosoft(msft,'2031-09-30',{...doc,pages:[],html:syntheticMicrosoftHtml().replaceAll('In millions','RMB in millions')}),/LAYOUT/);
  const renamed=parseMicrosoft(msft,'2031-09-30',{...doc,pages:[],html:syntheticMicrosoftHtml().replace('More Personal Computing','Devices and Consumer')});
  assert.equal(renamed.segments[0].rows[2].label,'Devices and Consumer');
  const partial=parseMicrosoft(msft,'2031-09-30',{...doc,pages:[],html:syntheticMicrosoftHtml().replace('<td>Revenue</td><td>$30</td><td>$20</td>','<td>Unverified</td><td>$30</td><td>$20</td>')});
  assert.equal(partial.segments[0].coverage,'partial');assert.equal(partial.segments[0].rows.length,2);
});
test('explicit ARIA captions are followed, and missing segment comparatives retain current revenue and share',()=>{
  let index=0;
  const html=syntheticMicrosoftHtml().replace(/<table><caption>([\s\S]*?)<\/caption>/g,(_,caption)=>{
    const id='financial-caption-'+index++;return '<p id="'+id+'">'+caption+'</p><table aria-labelledby="'+id+'">';
  });
  const ms=parseMicrosoft(msft,'2031-09-30',{...doc,pages:[],html:html.replace('<td>$70</td><td>$50</td>','<td>$70</td><td>—</td>')});
  assert.equal(ms.segments[0].rows[0].value,'70000000');assert.equal(ms.segments[0].rows[0].share,'46.67');assert.equal(ms.segments[0].rows[0].yoy,null);
  const pages=syntheticTencentPages();pages[1].items.find(i=>i.text==='25'&&i.x===294)!.text='—';
  pages[1].items.find(i=>i.text==='20%'&&i.x===368)!.text='NM';
  const hk=parseTencent(tencent,'2031-09-30',{...doc,pages});
  assert.equal(hk.segments[0].rows[0].value,'30000000');assert.equal(hk.segments[0].rows[0].priorValue,null);
  assert.equal(hk.segments[0].rows[0].share,'30');assert.equal(hk.segments[0].rows[0].yoy,null);
});
test('Moutai cumulative product denominator never becomes quarterly or consolidated; absent/reclassified comparatives stay missing',()=>{
  const current=parseMoutai(mt,'2031-09-30',{...doc,pages:syntheticMoutaiPages()}).segments[0];
  const base=parseMoutai(mt,'2030-09-30',{...doc,pages:syntheticMoutaiPages(2030)}).segments[0];
  assert.equal(current.period.mode,'cumulative');assert.equal(current.denominator.value,'1210000');assert.equal(current.dimension,'产品');
  assert.equal(current.rows[0].share,'82.85');assert.equal(compareSegments(current,base).rows[0].yoy,'0.00');
  const missing=compareSegments(current,undefined);assert.equal(missing.rows[0].priorValue,null);assert.match(missing.rows[0].reason!,/尚未核实/);
  const restated={...base,issues:['重列待核验']};assert.equal(compareSegments(current,restated).denominator.yoy,null);
  const wrongYear={...base,period:{...base.period,end:'2029-09-30'}};assert.equal(compareSegments(current,wrongYear).rows[0].yoy,null);
  const reclassified=structuredClone(base);reclassified.rows[0].originalLabel='Changed';assert.equal(compareSegments(current,reclassified).rows[0].yoy,null);
  const wrong=syntheticMoutaiPages();wrong[0].items.find(i=>i.text==='41.00')!.text='42.00';
  assert.throws(()=>parseMoutai(mt,'2031-09-30',{...doc,pages:wrong}),/RECONCILIATION/);
});
test('verified cells feed tables and indicators together, isolate wrong currencies, and retain four missing-period slots',()=>{
  const document=parseTencent(tencent,'2031-09-30',doc),anchor=document.cells[0].period;
  const research:Research={instrument:tencent,metrics:[{id:'eps',label:'稀释 EPS',statement:'income'}],periods:[anchor],directories:[],source:doc.report,checkedAt:doc.checkedAt,stale:false,issues:[]};
  const merged=mergeIssuerStatements(research,[document],anchor),p=merged.periods.find(p=>p.id===anchor.id)!;
  assert.equal(p.values.eps.value,'1.25');assert.equal(p.values.eps.comparison?.value,'1');assert.equal(p.values.eps.yoy,'25.00');
  assert.equal(p.indicatorValues?.epsGrowth.value,'25');assert.equal(p.indicatorValues?.grossMargin.value,'40');
  assert.equal(merged.statementHistory![p.id].length,4);assert.equal(merged.statementHistory![p.id].filter(p=>!Object.keys(p.values).length).length,3);
  const mismatched={...research,periods:[{...anchor,currency:'USD'}]};
  assert.equal(mergeIssuerStatements(mismatched,[document],anchor).periods.find(p=>p.id===anchor.id)!.values.eps,undefined);
  assert.equal(statementWindow(anchor,[anchor]).length,4);
  const normalized=normalizeFinancials(tencent,[{REPORT_DATE:'2031-09-30',START_DATE:'2031-07-01',REPORT_TYPE:'单季报',ACCOUNT_STANDARD:'IFRS',CURRENCY:'人民币',STD_ITEM_CODE:'004027003',ITEM_NAME:'基本每股盈利',AMOUNT:99}],[],[]);
  assert.equal(normalized.periods[0].values.eps,undefined);
});
