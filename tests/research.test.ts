import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFinancials} from '../backend/src/research/financials';
import {directories} from '../backend/src/research/materials';
import type {Instrument} from '../backend/src/watchlist/types';
const hk:Instrument={id:'HK:00700',market:'HK',venue:'HK',code:'00700',name:'合成公司',currency:'HKD'};

test('research keeps reporting currency, differences adjacent cumulative flows and never subtracts per-share earnings',()=>{
  const row=(end:string,start:string,code:string,value:number,type='三季报')=>({
    REPORT_DATE:end,START_DATE:start,STD_ITEM_CODE:code,AMOUNT:value,CURRENCY:'人民币',
    ACCOUNT_STANDARD:'国际会计准则',REPORT_TYPE:type,REPORT:end,
  });
  const income=[
    row('2025-06-30','2025-01-01','004001999',40,'中报'),
    row('2025-09-30','2025-01-01','004001999',75),
    row('2025-06-30','2025-01-01','004027003',1,'中报'),
    row('2025-09-30','2025-01-01','004027003',2),
  ];
  const balance=[row('2025-09-30','2025-01-01','004009999',200)];
  const cash=[row('2025-06-30','2025-01-01','003999',10,'中报'),row('2025-09-30','2025-01-01','003999',15)];
  const result=normalizeFinancials(hk,income,balance,cash);
  const quarter=result.periods.find(p=>p.id==='2025-09-30:quarterly')!;
  assert.equal(quarter.currency,'CNY');
  assert.equal(quarter.values.revenue.value,'35');
  assert.equal(quarter.values.revenue.derived,true);
  assert.equal(quarter.values.operatingCash.value,'5');
  assert.equal(quarter.values.assets.value,'200');
  assert.equal(quarter.values.eps,undefined);
  assert.ok(!result.periods.some(p=>p.id==='2025-06-30:quarterly'));
});

test('explicit single-quarter income retains EPS while missing cashflows use comparable cumulative differences',()=>{
  const cn:Instrument={...hk,id:'SH:600001',market:'CN',venue:'SH',code:'600001',currency:'CNY'};
  const base={CURRENCY:'CNY',REPORT_TYPE:'三季报',REPORT_DATE_NAME:'2025三季报'};
  const result=normalizeFinancials(cn,[
    {...base,REPORT_DATE:'2025-06-30',OPERATE_INCOME:30},
    {...base,REPORT_DATE:'2025-09-30',OPERATE_INCOME:50},
    {...base,REPORT_DATE:'2025-09-30',REPORT_TYPE:'单季报',OPERATE_INCOME:20,DILUTED_EPS:0.32},
  ],[],[
    {...base,REPORT_DATE:'2025-06-30',NETCASH_OPERATE:5},
    {...base,REPORT_DATE:'2025-09-30',NETCASH_OPERATE:8},
  ]);
  const quarter=result.periods.find(p=>p.id==='2025-09-30:quarterly')!;
  assert.equal(quarter.values.eps.value,'0.32');
  assert.equal(quarter.values.operatingCash.value,'3');
  assert.equal(quarter.values.operatingCash.derived,true);
  assert.equal(quarter.values.revenue.derived,false);
});

test('missing earlier cumulative period and nonpositive comparison bases remain unavailable',()=>{
  const row=(date:string,amount:number)=>({
    REPORT_DATE:date,START_DATE:date.slice(0,4)+'-01-01',REPORT_TYPE:'三季报',
    CURRENCY:'人民币',STD_ITEM_CODE:'004001999',AMOUNT:amount,
  });
  const result=normalizeFinancials(hk,[row('2024-09-30',-5),row('2025-09-30',20)],[],[]);
  assert.ok(result.periods.every(p=>p.mode==='cumulative'));
  assert.equal(result.periods.find(p=>p.end==='2025-09-30')!.values.revenue.yoy,null);
  assert.ok(directories(hk).every(d=>d.url.startsWith('https://')));
});

test('conflicting currencies within one report period are isolated',()=>{
  const row={REPORT_DATE:'2025-09-30',START_DATE:'2025-07-01',REPORT_TYPE:'单季报',STD_ITEM_CODE:'004001999',AMOUNT:10};
  assert.throws(()=>normalizeFinancials(hk,[{...row,CURRENCY:'人民币'},{...row,CURRENCY:'港元'}],[],[]),/CONFLICTING_REPORT_BASIS/);
});

test('annual capex cannot fill a single quarter when its comparable YTD amount was not disclosed',()=>{
  const stock:Instrument={id:'NASDAQ:TEST',market:'US',venue:'NASDAQ',code:'TEST',name:'合成公司',currency:'USD'};
  const row=(end:string,start:string,type:string,code:string,amount:number)=>({
    REPORT_DATE:end,START_DATE:start,REPORT_TYPE:type,CURRENCY:'人民币',ACCOUNT_STANDARD:'美国会计准则',
    STD_ITEM_CODE:code,AMOUNT:amount,
  });
  const result=normalizeFinancials(stock,[
    row('2025-09-30','2025-01-01','累计季报','004001999',90),
    row('2025-12-31','2025-01-01','年报','004001999',120),
    row('2025-12-31','2025-10-01','单季报','004001999',30),
  ],[],[
    row('2025-09-30','2025-01-01','累计季报','003999',15),
    row('2025-12-31','2025-01-01','年报','003999',20),
    row('2025-12-31','2025-01-01','年报','005002',-3),
    row('2025-12-31','2025-10-01','单季报','003999',5),
  ]);
  const annual=result.periods.find(p=>p.id==='2025-12-31:annual')!;
  const quarter=result.periods.find(p=>p.id==='2025-12-31:quarterly')!;
  assert.equal(annual.values.capex.value,'-3');
  assert.equal(annual.indicatorValues?.freeCash.value,'17');
  assert.equal(quarter.values.operatingCash.value,'5');
  assert.equal(quarter.values.capex,undefined);
  assert.equal(quarter.indicatorValues?.freeCash.value,null);
});

test('derived cash flows only supplement a reported quarter with the same currency, standard and dates',()=>{
  const cn:Instrument={...hk,id:'SH:600001',market:'CN',venue:'SH',code:'600001',currency:'CNY'};
  const quarter={REPORT_DATE:'2025-09-30',START_DATE:'2025-07-01',REPORT_TYPE:'单季报',CURRENCY:'CNY',ACCOUNT_STANDARD:'准则 A',OPERATE_INCOME:20};
  const cash={REPORT_TYPE:'中报',CURRENCY:'CNY',ACCOUNT_STANDARD:'准则 A',START_DATE:'2025-01-01'};
  for (const basis of [{},{CURRENCY:'USD'},{ACCOUNT_STANDARD:'准则 B'},{START_DATE:'2025-07-02'}]) {
    const result=normalizeFinancials(cn,[{...quarter,...basis}],[],[
      {...cash,REPORT_DATE:'2025-06-30',NETCASH_OPERATE:50},
      {...cash,REPORT_DATE:'2025-09-30',NETCASH_OPERATE:80},
    ]);
    const periods=result.periods.filter(p=>p.id==='2025-09-30:quarterly');
    assert.equal(periods.length,1);
    assert.equal(periods[0].values.revenue.value,'20');
    assert.equal(periods[0].values.operatingCash?.value,Object.keys(basis).length ? undefined : '30');
    assert.equal(periods[0].indicatorValues?.operatingCash.value,Object.keys(basis).length ? null : '30');
  }
});

test('non-calendar Hong Kong fiscal years keep the reported year for both half-years and derived single quarters',()=>{
  const stock={...hk,code:'09988'};
  const common={STD_ITEM_CODE:'004001999',CURRENCY:'人民币',ACCOUNT_STANDARD:'国际会计准则',START_DATE:'2025-04-01'};
  const r=normalizeFinancials(stock,[
    {...common,REPORT_DATE:'2025-06-30',REPORT:'2026/Q1',REPORT_TYPE:'一季报',AMOUNT:40},
    {...common,REPORT_DATE:'2025-09-30',REPORT:'2026/Q6',REPORT_TYPE:'中报',AMOUNT:90},
  ],[],[]);
  assert.equal(r.periods.find(p=>p.id==='2025-09-30:cumulative')?.label,'FY2026 上半年');
  assert.equal(r.periods.find(p=>p.id==='2025-09-30:quarterly')?.label,'FY2026 Q2');
});
