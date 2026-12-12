import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOfficialRoe, pdfPages} from '../backend/src/research/official-roe';
import {syntheticRoePdf} from './fixtures/research';
import type {Instrument} from '../backend/src/watchlist/types';
import {attachComparisons} from '../backend/src/research/indicators';
import type {FinancialPeriod} from '../backend/src/research/types';

test('official ROE extracts distinct quarter and YTD columns across a page break for arbitrary issuers and report years',async()=>{
  for(const [code,year,q,ytd] of [['600888',2023,'5.21','15.67'],['002111',2024,'-2.50','9.33']] as const) {
    const stock:Instrument={id:'SH:'+code,market:'CN',venue:'SH',code,name:'合成公司',currency:'CNY'};
    const pages=await pdfPages(syntheticRoePdf(code,year,q,ytd));
    const result=parseOfficialRoe(stock,year+'-09-30',pages,{title:year+'年第三季度报告',url:'https://static.cninfo.com.cn/finalpage/'+year+'-10-30/synthetic.PDF',source:'合成官方响应'},'synthetic-hash','2026-12-11');
    assert.equal(result.values.quarterly?.value,q);
    assert.equal(result.values.cumulative?.value,ytd);
    assert.equal(result.values.quarterly?.source?.page,2);
    assert.equal(result.values.quarterly?.source?.column,'本报告期');
    assert.equal(result.values.cumulative?.source?.column,'年初至报告期末');
    assert.deepEqual(result.issues,[]);
    assert.match(result.values.quarterly!.source!.url,/#page=2$/);
    assert.equal(result.values.quarterly!.source!.listingId,stock.id);
    assert.deepEqual(parseOfficialRoe({...stock,code:'999999'},year+'-09-30',pages,result.report!,'x','now').values,{});
    assert.deepEqual(parseOfficialRoe(stock,(year+1)+'-09-30',pages,result.report!,'x','now').values,{});
  }
});
test('missing percent units, missing period headers and ambiguous raw cells remain isolated',async()=>{
  const stock:Instrument={id:'SZ:002111',market:'CN',venue:'SZ',code:'002111',name:'合成公司',currency:'CNY'};
  const pages=await pdfPages(syntheticRoePdf(stock.code,2025,'5.25','15.60'));
  const report={title:'2025年第三季度报告',url:'https://static.cninfo.com.cn/finalpage/2025-10-30/synthetic.PDF',source:'合成官方响应'};
  for(const mutation of ['unit','headers','duplicate','adjusted']) {
    const modified=structuredClone(pages);
    if(mutation==='unit')modified[1].items=modified[1].items.filter(i=>!i.text.includes('%'));
    if(mutation==='headers')modified[0].items=modified[0].items.filter(i=>!i.text.includes('本报告期')&&!i.text.includes('年初至报告期'));
    if(mutation==='duplicate')modified[1].items.push({text:'9.99',x:235,y:697,width:40,height:10});
    if(mutation==='adjusted')modified[1].items.find(i=>i.text.includes('加权平均'))!.text='扣除非经常性损益后的加权平均净资产收益率';
    const value=parseOfficialRoe(stock,'2025-09-30',modified,report,'hash','now');
    assert.equal(value.values.quarterly,undefined);
    if(mutation!=='duplicate')assert.deepEqual(value.values,{});
  }
});
test('wrapped change headers and wrapped ROE labels do not hide the cumulative raw value or capture its percentage-point change',async()=>{
  const stock:Instrument={id:'SZ:002111',market:'CN',venue:'SZ',code:'002111',name:'合成公司',currency:'CNY'};
  const pages=await pdfPages(syntheticRoePdf(stock.code,2025,'5.25','15.60'));
  const change=pages[0].items.find(i=>i.text==='年初至报告期末比上年同期增减')!;
  change.text='年初至报告';pages[0].items.push({...change,text:'期末比上年同期增减',y:change.y-15});
  pages[1].items.find(i=>i.text==='加权平均净资产收益率')!.text='加权平均净资产收';
  pages[1].items.find(i=>i.text==='（%）')!.text='益率（%）';
  const result=parseOfficialRoe(stock,'2025-09-30',pages,{title:'合成报告',url:'https://static.cninfo.com.cn/finalpage/2025-10-30/synthetic.PDF',source:'合成来源'},'hash','now');
  assert.equal(result.values.quarterly?.value,'5.25');assert.equal(result.values.cumulative?.value,'15.60');
});
test('adjusted comparative columns retain original readings but quarantine an unverified comparison basis',async()=>{
  const stock:Instrument={id:'SZ:002111',market:'CN',venue:'SZ',code:'002111',name:'合成公司',currency:'CNY'};
  const pages=await pdfPages(syntheticRoePdf(stock.code,2025,'5.25','15.60'));
  pages[0].items.push({text:'调整前',x:315,y:380,width:30,height:10},{text:'调整后',x:365,y:380,width:30,height:10});
  const result=parseOfficialRoe(stock,'2025-09-30',pages,{title:'合成报告',url:'https://static.cninfo.com.cn/finalpage/2025-10-30/synthetic.PDF',source:'合成来源'},'hash','now');
  assert.equal(result.values.quarterly?.value,'5.25');assert.match(result.values.quarterly!.source!.comparisonNote!,/调整后可比原值/);
  const current:FinancialPeriod={id:'2025-09-30:quarterly',label:'2025 Q3',mode:'quarterly',start:'2025-07-01',end:'2025-09-30',currency:'CNY',standard:'合成准则',values:{},indicatorValues:{weightedRoe:result.values.quarterly!}};
  const prior:FinancialPeriod={...current,id:'2024-09-30:quarterly',label:'2024 Q3',start:'2024-07-01',end:'2024-09-30',indicatorValues:{weightedRoe:{value:'6.25',change:null}}};
  attachComparisons([prior,current],[{id:'weightedRoe',label:'合成 ROE',group:'profitability',unit:'percent',formula:'披露原值'}]);
  const reading=current.indicatorValues!.weightedRoe;
  assert.equal(reading.value,'5.25');assert.equal(reading.comparison?.value,'6.25');assert.equal(reading.change,null);
  assert.equal(reading.comparison?.comparable,false);assert.match(reading.comparison!.reason!,/调整后可比原值/);
});
