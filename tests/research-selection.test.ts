import test from 'node:test';
import assert from 'node:assert/strict';
import {comparable, modeSelection, resolveSelection, type Selection} from '../frontend/src/modules/research/model';
import {attachIndicators} from '../backend/src/research/indicators';
import type {FinancialPeriod} from '../backend/src/research/types';

const period=(end:string,mode:FinancialPeriod['mode'],start=end.slice(0,4)+'-01-01'):FinancialPeriod=>({
  id:end+':'+mode,start,end,mode,label:end,currency:'USD',standard:'合成准则',values:{},
});
const selection:Selection={tab:'financials',mode:'quarterly',end:'2023-12-31',selected:'2023-12-31',observed:'2023-12-31',
  statement:'highlights',metric:'revenue',indicator:'grossMargin',detail:false};
const periods=[period('2022-06-30','annual','2021-07-01'),period('2023-06-30','annual','2022-07-01'),
  period('2023-12-31','quarterly','2023-10-01'),period('2024-06-30','annual','2023-07-01')];

test('historical fiscal mode switches retain the observation date and restore the original quarter, including a link refresh',()=>{
  const annual={...selection,...modeSelection(periods,selection,'annual')};
  assert.equal(annual.selected,'2023-06-30');assert.equal(annual.observed,'2023-12-31');
  const refreshed=resolveSelection(periods,annual,true);
  assert.deepEqual(refreshed,annual);
  assert.equal(modeSelection(periods,refreshed,'quarterly').selected,'2023-12-31');
  assert.equal(comparable(periods,'annual',annual.end).at(-1)?.end,'2023-06-30');
});
test('same-end modes match exactly, and no completed period before an observation never falls forward',()=>{
  const q=period('2023-06-30','quarterly','2023-04-01');
  assert.equal(modeSelection([...periods,q],{...selection,observed:q.end,selected:q.end},'annual').selected,q.end);
  const empty={...selection,...modeSelection(periods,{...selection,observed:'2020-12-31'},'annual')};
  assert.equal(empty.selected,'');assert.equal(empty.end,'');
  assert.deepEqual(comparable(periods,'annual',empty.end),[]);
  assert.equal(resolveSelection(periods,empty,true).selected,'');
});
test('backend comparisons carry the actual 52/53-week fiscal slot and raw value; ambiguous or mismatched bases stay unavailable',()=>{
  const prior:FinancialPeriod={...period('2024-09-28','quarterly','2024-06-30'),fiscalYear:2024,fiscalQuarter:4,values:{
    gross:{value:'50',yoy:null,derived:false},revenue:{value:'100',yoy:null,derived:false}}};
  const current:FinancialPeriod={...period('2025-09-27','quarterly','2025-06-29'),fiscalYear:2025,fiscalQuarter:4,values:{
    gross:{value:'66',yoy:null,derived:false},revenue:{value:'120',yoy:null,derived:false}}};
  const stock={id:'NASDAQ:TEST',code:'TEST',market:'US' as const,venue:'NASDAQ',currency:'USD',name:'合成公司'};
  attachIndicators(stock,[prior,current],[]);
  assert.equal(current.indicatorValues?.grossMargin.comparison?.period?.end,prior.end);
  assert.equal(current.indicatorValues?.grossMargin.comparison?.value,'50');
  assert.equal(current.indicatorValues?.grossMargin.change,'5.00');
  const wrong={...prior,fiscalQuarter:3};attachIndicators(stock,[wrong,current],[]);
  assert.equal(current.indicatorValues?.grossMargin.change,null);
  assert.match(current.indicatorValues!.grossMargin.comparison!.reason!,/同币种、同准则、同长度/);
  attachIndicators(stock,[prior,{...prior,id:'duplicate'},current],[]);
  assert.equal(current.indicatorValues?.grossMargin.comparison?.comparable,false);
});
test('amount comparisons expose a zero or negative base without calculating a percentage',()=>{
  const prior=period('2024-12-31','annual'),current=period('2025-12-31','annual');
  prior.values.operatingCash={value:'0',yoy:null,derived:false};
  current.values.operatingCash={value:'12',yoy:null,derived:false};
  attachIndicators({id:'NASDAQ:TEST',code:'TEST',market:'US',venue:'NASDAQ',currency:'USD',name:'合成公司'},[prior,current],[]);
  const reading=current.indicatorValues!.operatingCash;
  assert.equal(reading.comparison?.value,'0');assert.equal(reading.change,null);
  assert.match(reading.comparison!.reason!,/基数为零或负数/);
});
