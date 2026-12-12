import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Day, Position, Row, Snapshot} from '../backend/src/accounting';
import {summarizeOptions as calculateSummary} from '../backend/src/options-summary';
import {readOptionSource} from '../backend/src/options-source';
import {sha256} from '../backend/src/accounting';
import type {PositionAverageCosts} from '../backend/src/position-average-cost';
import Decimal from 'decimal.js';
import {cashXml} from './fixtures/ledger';

const position = (values: Row): Position => ({conid:'1',assetCategory:'OPT',symbol:'AAA 261211P00100000',underlyingSymbol:'AAA',underlyingConid:'stock',currency:'USD',quantity:'-2',multiplier:'100',strike:'100',putCall:'P',subCategory:'P',cost:'-200',value:'-80',unrealized:'120',baseValue:'-80',fxRateToBase:'1',expiry:'20261211',...values});
function fixture(): Snapshot {
  const last = {date:'20261204',rates:{USD:'1',HKD:'0.125',EUR:'1.2'},interestAccrual:'-3',cash:[{currency:'USD',settled:'30000',balance:'29099'},{currency:'HKD',settled:'16000',balance:'16000'}],positions:[
    position({conid:'stock',assetCategory:'STK',symbol:'AAA',quantity:'1',multiplier:'1',value:'100',unrealized:'0'}),
    position({conid:'fund',assetCategory:'STK',symbol:'CASHETF',quantity:'1000',multiplier:'1',value:'100000',unrealized:'0'}),
    position({}), position({conid:'2',symbol:'HKPUT',currency:'HKD',quantity:'-1',multiplier:'200',strike:'80',unrealized:'-40'}),
    position({conid:'3',putCall:'C',subCategory:'C',strike:'110',quantity:'-1',unrealized:'10'}),
  ]} as unknown as Day;
  return {status:'passed',period:['20261203','20261204'],days:[{...last,date:'20261203',rates:{USD:'1',HKD:'0.1',EUR:'1.2'}},last],trades:[
    {tradeID:'buy',assetCategory:'STK',conid:'stock',currency:'USD',ibCommission:'-1'},
    {tradeID:'sell',assetCategory:'STK',conid:'stock',currency:'USD',ibCommission:'-1'},
    {tradeID:'o1',assetCategory:'OPT',reportDate:'20261203',currency:'USD',calculatedRealized:'20'},
    {tradeID:'o2',assetCategory:'OPT',reportDate:'20261203',currency:'HKD',calculatedRealized:'100'},
    {tradeID:'assigned',assetCategory:'OPT',reportDate:'20261204',currency:'USD',calculatedRealized:'0',transferredPremium:'200'},
  ],cashEvents:[
    {transactionID:'buy',type:'Security trade',currency:'USD',amount:'-1001',settleDate:'20261207'},
    {transactionID:'sell',type:'Security trade',currency:'USD',amount:'99',settleDate:'20261207'},
  ],options:[],sources:[],events:[],assignments:[]} as unknown as Snapshot;
}
const instrumentRows = (): Row[] => fixture().days.at(-1)!.positions.filter(p => p.assetCategory === 'OPT').map(p => ({...p, underlyingCategory: 'STK', settlementPolicyMethod: 'Delivery'}));
const averages = (snapshot: Snapshot): PositionAverageCosts => {
  const last = snapshot.days.at(-1)!;
  return {asOf:last.date,totalUnrealizedBase:null,issue:null,byConid:Object.fromEntries(last.positions.filter(p=>p.assetCategory==='OPT').map(p=>{
    const rate=last.rates[p.currency];
    return [p.conid,{unitPrice:null,costBasis:null,unrealized:p.unrealized,returnPercent:null,
      baseUnrealized:rate?new Decimal(p.unrealized).times(rate).toFixed():null,issue:null}];
  }))};
};
const summarizeOptions = (snapshot: Snapshot, symbols: string[] = [], fx: Row[] = [], instruments = instrumentRows()) => calculateSummary(snapshot, symbols, fx, instruments, averages(snapshot));
test('remaining cash includes configured asset and gross put reserve at actual multiplier; settlement fees deducted once',()=>{
  const s=fixture(), before=JSON.stringify(s), r=summarizeOptions(s,['CASHETF','CASHETF']);
  assert.equal(r.cash.issue,null); assert.equal(r.cash.amount,'30997'); assert.equal(r.cash.putReserve,'22000'); assert.equal(r.cash.remaining,'108997');
  assert.equal(r.cash.equivalents.length,1); assert.equal(JSON.stringify(s),before);
  assert.equal(r.unrealized.amount,'125');
  assert.equal(r.realized.amount,'30'); // FX on recognition date; no transferred premium added.
  assert.deepEqual(r.realized.currencies,[{currency:'HKD',amount:'100'},{currency:'USD',amount:'20'}]);
  assert.deepEqual(r.cash.currencyComparison,{issue:null,rows:[
    {currency:'HKD',settled:'16000',putReserve:'16000',difference:'0',issue:null},
    {currency:'USD',settled:'30000',putReserve:'20000',difference:'10000',issue:null},
  ]});
});
test('option holding summary uses backend average-cost P&L and isolates missing values',()=>{
  const s=fixture(), a=averages(s);
  a.byConid['1'].unrealized='130';a.byConid['1'].baseUnrealized='130';
  assert.equal(calculateSummary(s,[],[],instrumentRows(),a).unrealized.amount,'135');
  a.byConid['1'].unrealized=null;a.byConid['1'].baseUnrealized=null;
  const missing=calculateSummary(s,[],[],instrumentRows(),a).unrealized;
  assert.equal(missing.amount,null);assert.ok(missing.issue);
});
test('budget retains negative balances and obligations past expiry; long puts and calls do not offset cash reserve',()=>{
  const s=fixture(), last=s.days.at(-1)!;
  last.cash=[{currency:'USD',settled:'-500',balance:'-500'}];s.cashEvents=[];last.interestAccrual='0';
  last.positions.push(position({conid:'long',quantity:'3'}));last.positions[2].expiry='20200101';
  const instruments=instrumentRows();instruments[0].expiry='20200101';
  assert.equal(summarizeOptions(s,[],[],instruments).cash.remaining,'-22500');
});
test('missing FX or unsupported/adjusted contracts isolate the budget instead of filling zero',()=>{
  for(const change of [(s:Snapshot)=>{delete s.days.at(-1)!.rates.HKD;},(s:Snapshot)=>{s.days.at(-1)!.positions[2].multiplier='';},(s:Snapshot)=>{s.days.at(-1)!.positions[2].symbol='AAA1 261211P00100000';},(s:Snapshot)=>{s.days.at(-1)!.positions[2].underlyingConid='unknown';}]) {
    const s=fixture();change(s);const r=summarizeOptions(s);assert.equal(r.cash.remaining,null);assert.ok(r.cash.issue);
  }
});
test('puts on stocks never held or traded still reserve cash using verified contract metadata',()=>{
  const s=fixture();s.days.at(-1)!.positions=s.days.at(-1)!.positions.filter(p=>p.assetCategory!=='STK');
  s.trades=s.trades.filter(t=>t.assetCategory!=='STK');s.cashEvents=[];
  const before=JSON.stringify(s), r=summarizeOptions(s);
  assert.equal(r.cash.issue,null);assert.equal(r.cash.putReserve,'22000');assert.equal(r.cash.remaining,'9997');
  assert.equal(JSON.stringify(s),before);
});
test('missing, conflicting, cash-settled and non-stock contract metadata keep the budget unavailable',()=>{
  const s=fixture();
  const changes: ((rows: Row[])=>void)[] = [
    rows=>rows.splice(0,1),
    rows=>{rows[0].underlyingCategory='IND';},
    rows=>{rows[0].settlementPolicyMethod='Cash';},
    rows=>{rows[0].settlementPolicyMethod='';},
    rows=>{rows[0].multiplier='200';},
    rows=>{rows[0].strike='99';},
    rows=>{rows[0].underlyingConid='other';},
    rows=>{rows[0].expiry='20261218';},
    rows=>{rows[0].description='Adjusted contract';},
    rows=>{rows.push({...rows[0],settlementPolicyMethod:'Cash'});},
  ];
  for(const change of changes){
    const rows=instrumentRows();change(rows);const r=summarizeOptions(s,[],[],rows);
    assert.equal(r.cash.remaining,null);assert.ok(r.cash.issue);
    assert.equal(r.unrealized.issue,null);assert.equal(r.realized.issue,null);
  }
  assert.equal(calculateSummary(s).cash.remaining,null);
  const rows=instrumentRows();rows.push({...rows[0]});rows[0].multiplier='100.0';
  assert.equal(summarizeOptions(s,[],[],rows).cash.issue,null);
});
test('option source metadata is hash verified and limited to the snapshot date',async()=>{
  const row=instrumentRows()[0];
  const info=(values:Row)=>'<SecurityInfo '+Object.entries(values).map(([k,v])=>`${k}="${v}"`).join(' ')+'/>';
  const statement=(date:string,metadata:string)=>cashXml(date).match(/<FlexStatement [\s\S]*<\/FlexStatement>/)![0].replace('</FlexStatement>',`<SecuritiesInfo>${metadata}</SecuritiesInfo></FlexStatement>`);
  const xml='<FlexQueryResponse><FlexStatements>'+statement('20261203',info({...row,settlementPolicyMethod:'Cash'}))+statement('20261204',info(row))+'</FlexStatements></FlexQueryResponse>';
  const bytes=new TextEncoder().encode(xml),hash=await sha256(bytes);
  const incomplete=new TextEncoder().encode(xml.replace(/<ChangeInNAV[^>]+\/>/g,'<ChangeInNAV/>'));
  await assert.rejects(()=>readOptionSource(incomplete,'incomplete.xml',hash,'20261204'),{code:'MISSING_DAILY_TWR'});
  const result=await readOptionSource(bytes,'synthetic.xml',hash,'20261204');
  assert.equal(result.instruments.length,1);assert.equal(result.instruments[0].underlyingCategory,'STK');
  assert.equal(result.instruments[0].settlementPolicyMethod,'Delivery');
  assert.deepEqual((await readOptionSource(bytes,'synthetic.xml',hash,'20261205')).instruments,[]);
  await assert.rejects(()=>readOptionSource(new TextEncoder().encode(xml.replaceAll('Delivery','Cash')),'synthetic.xml',hash,'20261204'),/校验失败/);
});
test('pending FX validates source funding legs and excludes immediately settled commission',()=>{
  const s=fixture();s.cashEvents=[
    {transactionID:'fx',type:'FX trade',currency:'EUR',amount:'50',settleDate:'20261207'},
    {transactionID:'fx',type:'FX trade',currency:'USD',amount:'-62',settleDate:'20261207'},
  ];
  const fx={tradeID:'fx',assetCategory:'CASH',symbol:'EUR.USD',currency:'USD',quantity:'50',tradePrice:'1.2',proceeds:'-60',ibCommission:'-2',settleDateTarget:'20261207',netCash:'999999'};
  const r=summarizeOptions(s,[],[fx]);assert.equal(r.cash.pendingDebits,'60');assert.equal(r.cash.amount,'31937');
  assert.equal(summarizeOptions(s).cash.remaining,null);
  assert.equal(summarizeOptions(s,[],[{...fx,proceeds:'-61'}]).cash.remaining,null);
  s.cashEvents[1].amount='-63';assert.equal(summarizeOptions(s,[],[fx]).cash.remaining,null);
});
test('empty options produce actual zero earnings, while unverified snapshots stay unavailable',()=>{
  const s=fixture();s.days.at(-1)!.positions=[];s.trades=[];s.cashEvents=[];
  assert.equal(summarizeOptions(s).unrealized.amount,'0');assert.equal(summarizeOptions(s).realized.amount,'0');
  s.status='quarantined';assert.equal(summarizeOptions(s).cash.remaining,null);
});

test('reserve rows group by expiry and conid, use actual multipliers and reconcile to the unrounded USD total', () => {
  const s = fixture(), last = s.days.at(-1)!;
  const hk = last.positions.find(p => p.conid === '2')!;
  hk.expiry = '20270115'; hk.strike = '20.1234';
  const sameName = {...hk, conid:'22', quantity:'-2'};
  last.positions.unshift(sameName);
  last.positions.push(position({conid:'long',quantity:'1'}), position({conid:'flat',quantity:'0'}));
  const metadata = last.positions.map(p => ({...p, underlyingCategory:'STK', settlementPolicyMethod:'Delivery'}));
  const cash = summarizeOptions(s, [], [], [...metadata, ...metadata]).cash;
  assert.deepEqual(cash.reserveRows?.map(r => [r.conid,r.expiry,r.nativeAmount,r.usdAmount,r.issue]), [
    ['1','20261211','20000','20000',null], ['2','20270115','4024.68','503.085',null], ['22','20270115','8049.36','1006.17',null],
  ]);
  assert.equal(cash.putReserve,'21509.255');
  assert.equal(cash.remaining,'9487.745');
});

test('every unresolved obligation stays identifiable alongside verified rows without publishing a partial budget', () => {
  const s = fixture(), last = s.days.at(-1)!;
  last.positions.push(position({conid:'4'}), position({conid:'5',putCall:'',symbol:'UNCLASSIFIED'}));
  const metadata = instrumentRows();
  metadata.push({...metadata[0],conid:'4',strike:'25'});
  const r = summarizeOptions(s, [], [], metadata.filter(row => row.conid !== '2'));
  const byId = new Map(r.cash.reserveRows!.map(row => [row.conid,row]));
  assert.equal(byId.get('1')?.usdAmount,'20000');
  assert.match(byId.get('2')!.issue!,/缺少合约交割资料/);
  assert.match(byId.get('4')!.issue!,/资料与持仓不一致/);
  assert.match(byId.get('5')!.issue!,/方向/);
  assert.ok([...byId.values()].filter(row => row.issue).every(row => row.nativeAmount === null && row.usdAmount === null));
  assert.equal(r.cash.amount,'30997'); assert.equal(r.cash.putReserve,null); assert.equal(r.cash.remaining,null);
  assert.equal(r.unrealized.issue,null); assert.equal(r.realized.issue,null);
});

test('missing conversion keeps the native amount and settlement errors leave verified reserves available', () => {
  const s = fixture(), last = s.days.at(-1)!;
  delete last.rates.HKD;
  const missing = summarizeOptions(s).cash, row = missing.reserveRows!.find(r => r.conid === '2')!;
  assert.equal(row.nativeAmount,'16000'); assert.equal(row.usdAmount,null); assert.match(row.issue!,/HKD 汇率/);
  assert.equal(missing.putReserve,null); assert.equal(missing.remaining,null);
  assert.deepEqual(missing.currencyComparison?.rows.find(r => r.currency === 'HKD'),
    {currency:'HKD',settled:'16000',putReserve:'16000',difference:'0',issue:null});
  last.rates.HKD = '0.125'; s.cashEvents[0].settleDate = '';
  const incompleteCash = summarizeOptions(s).cash;
  assert.equal(incompleteCash.putReserve,'22000'); assert.equal(incompleteCash.reserveRows!.length,2);
  assert.equal(incompleteCash.amount,null); assert.equal(incompleteCash.remaining,null); assert.match(incompleteCash.issue!,/结算/);
});

test('a verified empty set and an unavailable snapshot have distinct reserve representations', () => {
  const s = fixture(), last = s.days.at(-1)!;
  last.positions = last.positions.filter(p => p.assetCategory !== 'OPT' || p.putCall === 'C');
  const empty = summarizeOptions(s).cash;
  assert.deepEqual(empty.reserveRows,[]); assert.equal(empty.putReserve,'0'); assert.equal(empty.remaining,'30997');
  assert.deepEqual(empty.currencyComparison,{rows:[],issue:null});
  s.status = 'quarantined';
  const unknown = summarizeOptions(s).cash;
  assert.equal(unknown.reserveRows,null); assert.equal(unknown.putReserve,null); assert.equal(unknown.remaining,null);
  assert.equal(unknown.currencyComparison,null);
});

test('an unconfirmed expiry is grouped after dated contracts and cannot release cash', () => {
  const s = fixture(); s.days.at(-1)!.positions.find(p => p.conid === '1')!.expiry = '20261340';
  const cash = summarizeOptions(s).cash;
  assert.deepEqual(cash.reserveRows?.map(r => [r.conid,r.expiry]),[['2','20261211'],['1','']]);
  assert.match(cash.reserveRows![1].issue!,/到期日/); assert.equal(cash.putReserve,null); assert.equal(cash.remaining,null);
});

test('native cash comparison aggregates all same-currency puts without netting longs, calls, accruals or pending cash', () => {
  const s = fixture(), last = s.days.at(-1)!;
  const hk = last.positions.find(p => p.conid === '2')!;
  last.positions.push({...hk,conid:'22',quantity:'-2'}, {...hk,conid:'long',quantity:'10'});
  last.cash = [{currency:'USD',settled:'0'}, {currency:'HKD',settled:'-1000'}];
  const metadata = last.positions.filter(p => p.assetCategory === 'OPT').map(p => ({...p,underlyingCategory:'STK',settlementPolicyMethod:'Delivery'}));
  const before = JSON.stringify(s), result = summarizeOptions(s,['CASHETF'],[],metadata);
  assert.deepEqual(result.cash.currencyComparison,{issue:null,rows:[
    {currency:'HKD',settled:'-1000',putReserve:'48000',difference:'-49000',issue:null},
    {currency:'USD',settled:'0',putReserve:'20000',difference:'-20000',issue:null},
  ]});
  assert.equal(JSON.stringify(s),before);
});

test('native cash comparison preserves verified reserve when cash is missing, invalid or duplicated', () => {
  const cases: Row[][] = [
    [{currency:'USD',settled:'30000'}],
    [{currency:'USD',settled:'30000'},{currency:'HKD',settled:'NaN'}],
    [{currency:'USD',settled:'30000'},{currency:'HKD',settled:'1'},{currency:'HKD',settled:'1'}],
  ];
  for (const cash of cases) {
    const s = fixture(); s.days.at(-1)!.cash = cash;
    const comparison = summarizeOptions(s).cash.currencyComparison!;
    const hk = comparison.rows.find(row => row.currency === 'HKD')!;
    assert.equal(hk.settled,null); assert.equal(hk.putReserve,'16000'); assert.equal(hk.difference,null); assert.ok(hk.issue);
    assert.equal(comparison.rows.find(row => row.currency === 'USD')?.difference,'10000');
  }
});

test('unverified native obligations isolate only their known currency and unknown currency blocks every comparison', () => {
  for (const patch of [{putCall:''},{quantity:'NaN'}]) {
    const s = fixture(); Object.assign(s.days.at(-1)!.positions.find(p => p.conid === '1')!,patch);
    const comparison = summarizeOptions(s).cash.currencyComparison!;
    const usd = comparison.rows.find(row => row.currency === 'USD')!;
    assert.equal(usd.settled,'30000'); assert.equal(usd.putReserve,null); assert.equal(usd.difference,null); assert.ok(usd.issue);
    assert.equal(comparison.rows.find(row => row.currency === 'HKD')?.difference,'0');
  }
  const s = fixture(); s.days.at(-1)!.positions.find(p => p.conid === '1')!.currency = '';
  const comparison = summarizeOptions(s).cash.currencyComparison!;
  assert.match(comparison.issue!,/义务的币种/);
  assert.ok(comparison.rows.every(row => row.putReserve === null && row.difference === null && row.issue));
});

test('a native comparison never sums a partial set of verified same-currency obligations', () => {
  const s = fixture(), last = s.days.at(-1)!;
  last.positions.push({...last.positions.find(p => p.conid === '2')!,conid:'unverified'});
  const comparison = summarizeOptions(s).cash.currencyComparison!;
  const hk = comparison.rows.find(row => row.currency === 'HKD')!;
  assert.equal(hk.settled,'16000'); assert.equal(hk.putReserve,null); assert.equal(hk.difference,null);
  assert.match(hk.issue!,/交割资料/);
  assert.equal(comparison.rows.find(row => row.currency === 'USD')?.difference,'10000');
});
