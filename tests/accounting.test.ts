import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import Decimal from 'decimal.js';
import {parseSource,replay,AccountingError,type Source,type Snapshot,type Row} from '../lib/accounting';
import {authorize,sameOrigin} from '../lib/security';

const fixture=(trade='',extra='',cash='91',quantity='1',cost='9')=>`<?xml version="1.0"?><FlexQueryResponse><FlexStatements count="1"><FlexStatement accountId="TEST001" fromDate="20261016" toDate="20261016"><AccountInformation currency="USD" taxLotMatchingMethod="FIFO"/><CashReport><CashReportCurrency currency="USD" levelOfDetail="Currency" startingCash="100" endingCash="${cash}" endingSettledCash="${cash}"/></CashReport><OpenPositions>${quantity==='0'?'':`<OpenPosition levelOfDetail="SUMMARY" conid="1" assetCategory="STK" symbol="TEST" currency="USD" position="${quantity}" markPrice="10" multiplier="1" costBasisMoney="${cost}" positionValue="10" fifoPnlUnrealized="1" fxRateToBase="1"/>`}</OpenPositions><Trades>${trade}</Trades><CashTransactions/><EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="20261016" total="101" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase><ChangeInNAV startingValue="100" endingValue="101" twr="1" depositsWithdrawals="0"/><FIFOPerformanceSummaryInBase/><ConversionRates/><OptionEAE/><Transfers/><CorporateActions/>${extra}</FlexStatement></FlexStatements></FlexQueryResponse>`;
const bytes=(v:string)=>new TextEncoder().encode(v);
const approx=(a:string,b:string,tolerance='0.00001')=>assert.ok(new Decimal(a).minus(b).abs().lte(tolerance),`${a} != ${b}`);
let sources:Source[]=[];let snapshot:Snapshot;
try{for(const file of (await readdir('private')).filter(f=>f.endsWith('.xml')).sort())sources.push(await parseSource(new Uint8Array(await readFile(`private/${file}`)),file));if(sources.length)snapshot=replay(sources);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
test('private source golden replay: all daily NAV, positions, cash and contract attribution',{skip:!sources.length},async()=>{
  const expected=JSON.parse(await readFile('private/golden-expectations.json','utf8'));
  assert.equal(snapshot.status,'passed');assert.equal(snapshot.days.length,expected.days);assert.equal(snapshot.options.length,expected.options);assert.equal(snapshot.assignments.length,expected.assignments);
  const golden=JSON.parse(await readFile('private/golden.json','utf8'));
  const nav=JSON.parse(await readFile('private/golden-nav.json','utf8'));
  const positions=JSON.parse(await readFile('private/golden-positions.json','utf8'));
  const cash=JSON.parse(await readFile('private/golden-cash.json','utf8'));
  for(const day of nav){const current=snapshot.days.find(d=>d.date===day.date)!;assert.ok(current);approx(current.nav,day.calculated_nav,'0.00000001');}
  for(const p of positions){const current=snapshot.days.find(d=>d.date===p.date)!.positions.find(d=>d.conid===p.conid)!;assert.ok(current);approx(current.quantity,p.quantity,'0');approx(current.cost,p.cost);approx(current.unrealized,p.unrealized);}
  for(const c of cash){const current=snapshot.days.find(d=>d.date===c.date)!.cash.find(d=>d.currency===c.currency)!;assert.ok(current);approx(current.balance,c.calculated,'0.00000001');approx(current.settled,c.settled_calculated,'0.00000001');}
  for(const o of golden.options){const current=snapshot.options.find(v=>v.conid===o.conid)!;assert.ok(current);approx(current.realized,o.realized);approx(current.transferredToStock,o.transferred_to_stock);approx(current.netPremiumCash,o.net_premium_cash);approx(current.unrealized,o.unrealized);}
  const sample=snapshot.options.find(o=>o.symbol===expected.sample.symbol)!;approx(sample.realized,expected.sample.realized,expected.sample.tolerance);
  approx(snapshot.days.at(-1)!.accrual,expected.accrual,'0');
});
test('reimporting identical sources does not duplicate trades or days',{skip:!sources.length},()=>{
  const again=replay([...sources,...sources]);assert.equal(again.days.length,snapshot.days.length);assert.equal(again.trades.length,snapshot.trades.length);assert.equal(again.status,'passed');
});
test('a conflicting overlapping daily report is isolated',{skip:!sources.length},()=>{
  const changed=structuredClone(sources[1]);(changed.statements[0].node.ChangeInNAV as Row).twr='99';assert.throws(()=>replay([...sources,changed]),(e:AccountingError)=>e.code==='OVERLAP_CONFLICT');
});
test('reordered FX rows deduplicate but changed rates and duplicate rows still conflict',async()=>{
  const base=fixture('','','100','0').replace('total="101"','total="100"').replace('endingValue="101" twr="1"','endingValue="100" twr="0"');
  const hkd='<ConversionRate fromCurrency="HKD" toCurrency="USD" rate="0.12742"/>';
  const twd='<ConversionRate fromCurrency="TWD" toCurrency="USD" rate="0.030822"/>';
  const source=async(rates:string)=>parseSource(bytes(base.replace('<ConversionRates/>',`<ConversionRates>${rates}</ConversionRates>`)),'fx.xml');
  const original=await source(hkd+twd), reordered=await source(twd+hkd);
  assert.deepEqual(original.statements,reordered.statements);
  assert.equal(replay([original,reordered]).status,'passed');
  const changed=await source((twd+hkd).replace('0.12742','0.12743'));
  await assert.rejects(()=>source(twd+hkd+hkd),(e:AccountingError)=>e.code==='DAILY_ROW_DUPLICATE');
  assert.throws(()=>replay([original,changed]),(e:AccountingError)=>e.code==='OVERLAP_CONFLICT');
});
test('missing cash flow cannot publish a candidate snapshot',{skip:!sources.length},()=>{
  const changed=structuredClone(sources);const day=changed.flatMap(s=>s.statements).find(s=>((s.node.CashTransactions as Record<string,unknown>)?.CashTransaction as unknown[])?.length)!;
  const cash=day.node.CashTransactions as Record<string,unknown>;const records=Array.isArray(cash.CashTransaction)?cash.CashTransaction:[cash.CashTransaction];(records[0] as Row).amount='0';
  const result=replay(changed);assert.equal(result.status,'quarantined');assert.ok(result.checks.cash_trade_date.exceptions>0);assert.ok(result.checks.reconstructed_nav.exceptions>0);
});
test('wrong option multiplier is detected independently of reported NAV',{skip:!sources.length},()=>{
  const changed=structuredClone(sources);for(const day of changed.flatMap(s=>s.statements)){const node=day.node.Trades as Record<string,unknown>;const ts=(Array.isArray(node?.Trade)?node.Trade:[node?.Trade]).filter(Boolean) as Row[];const option=ts.find(t=>t.assetCategory==='OPT'&&t.transactionType==='ExchTrade');if(option){option.multiplier='1000';break;}}
  const result=replay(changed);assert.equal(result.status,'quarantined');assert.ok(result.checks.security_proceeds.exceptions>0);
});
test('a missing weekday blocks publication',{skip:!sources.length},()=>{
  const changed=structuredClone(sources);changed[0].statements.splice(2,1);assert.throws(()=>replay(changed),(e:AccountingError)=>e.code==='DATE_GAP');
});
test('XXE, missing fields and unsupported assets fail closed',async()=>{
  await assert.rejects(()=>parseSource(bytes('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><FlexQueryResponse/>'),'x.xml'),(e:AccountingError)=>e.code==='UNSAFE_XML');
  await assert.rejects(()=>parseSource(bytes(fixture().replace('currency="USD" levelOfDetail="Currency" startingCash="100" endingCash="91" endingSettledCash="91"','currency="USD" levelOfDetail="Currency" startingCash="100" endingCash="91"')),'x.xml').then(s=>replay([s])),(e:AccountingError)=>['OPENING_LOTS_REQUIRED','MISSING_FIELD'].includes(e.code));
  await assert.rejects(()=>parseSource(bytes(fixture().replace('assetCategory="STK"','assetCategory="FUT"')),'x.xml'),(e:AccountingError)=>e.code==='UNSUPPORTED_ASSET');
  await assert.rejects(()=>parseSource(bytes(fixture().replace('<Transfers/>','<Transfers><Transfer quantity="10"/></Transfers>')),'x.xml'),(e:AccountingError)=>e.code==='UNSUPPORTED_EVENT');
});
test('unknown opening lots and report type cannot fabricate cost',async()=>{
  const s=await parseSource(bytes(fixture()),'x.xml');assert.throws(()=>replay([s]),(e:AccountingError)=>e.code==='OPENING_LOTS_REQUIRED');
  await assert.rejects(()=>parseSource(bytes(fixture().replace('fromDate="20261016"','fromDate="20261001"')),'x.xml'),(e:AccountingError)=>e.code==='DAILY_REQUIRED');
});
test('authentication and CSRF boundaries reject missing identity and cross-origin writes',()=>{
  assert.equal(authorize(new Request('https://private.test/api/data')),null);
  assert.equal(authorize(new Request('https://private.test/api/data',{headers:{'oai-authenticated-user-id':'owner'}})),'owner');
  assert.equal(sameOrigin(new Request('https://private.test/api/imports',{method:'POST',headers:{origin:'https://evil.test'}})),false);
  assert.equal(sameOrigin(new Request('https://private.test/api/imports',{method:'POST'})),false);
  assert.equal(sameOrigin(new Request('https://private.test/api/imports',{method:'POST',headers:{origin:'https://private.test'}})),true);
});
