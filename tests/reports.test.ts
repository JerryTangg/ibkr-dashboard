import test from 'node:test';
import assert from 'node:assert/strict';
import {readReportXml, reportRows, validateReportRange} from '../backend/src/reports';
import {presetRange, rangeError} from '../frontend/src/modules/reports/dates';

export const reportStatement = (date: string, start = '100', end = '102', flow = '0', rate = '2', records = '') => `<FlexStatement accountId="SYNTHETIC01" fromDate="${date}" toDate="${date}"><AccountInformation currency="USD"/><CashReport/><OpenPositions/><Trades>${records}</Trades>${flow === '0' ? '<CashTransactions/>' : `<CashTransactions><CashTransaction transactionID="flow-${date}" type="Deposits/Withdrawals" currency="USD" amount="${flow}"/></CashTransactions>`}<EquitySummaryInBase><EquitySummaryByReportDateInBase reportDate="${date}" total="${end}" dividendAccruals="0" interestAccruals="0"/></EquitySummaryInBase><ChangeInNAV startingValue="${start}" endingValue="${end}" depositsWithdrawals="${flow}" twr="${rate}"/><ConversionRates/><Transfers/><CorporateActions/></FlexStatement>`;
export const reportXml = (...statements: string[]) => `<FlexQueryResponse><FlexStatements>${statements.join('')}</FlexStatements></FlexQueryResponse>`;
const trade = '<Trade tradeID="test-1" reportDate="20261102" tradeDate="20261102" symbol="AAA" currency="USD" buySell="BUY" quantity="10" tradePrice="12" proceeds="-120" ibCommission="-1" ibCommissionCurrency="USD" netCash="-121"/>';

test('transaction tax date-time retains its lawful source grain and rejects impossible calendar days or clock values',async()=>{
  const xml=(date:string)=>reportXml(reportStatement('20261102').replace('</FlexStatement>',`<TransactionTaxes><TransactionTax date="${date}" type="Synthetic tax" currency="USD"/></TransactionTaxes></FlexStatement>`));
  const report=await readReportXml(xml('20261102;093000'),{from:'20261102',to:'20261102'});
  assert.equal(report.rows.find(row=>row.sourceSection==='TransactionTaxes')!.fields.date,'20261102;093000');
  assert.equal(report.overview.issue,null);
  for(const date of ['20260230;093000','20261102;250000','20261102;096000','20261102garbage'])await assert.rejects(()=>readReportXml(xml(date),{from:'20261102',to:'20261102'}),{code:'REPORT_DATE'});
});

test('report dates reject invalid/future/overlong ranges and presets use the server cutoff', () => {
  assert.deepEqual(validateReportRange({from:'20261101',to:'20261130'},'20261204'),{from:'20261101',to:'20261130'});
  for (const r of [{from:'20260230',to:'20260301'},{from:'20261205',to:'20261204'},{from:'20250101',to:'20261201'},{from:'20261207',to:'20261207'}]) assert.throws(()=>validateReportRange(r,'20261204'));
  assert.deepEqual(presetRange('last','20260102'),{from:'20251201',to:'20251231'});
  assert.deepEqual(presetRange('quarter','20261204'),{from:'20261001',to:'20261204'});
  assert.equal(rangeError('20261101','20261130','20261204'),'');
  assert.ok(rangeError('20260230','20260301','20261204'));
});
test('a period report reads without opening lots and computes period TWR/Dietz with real calendar weights', async () => {
  const xml = reportXml(reportStatement('20261102','100','102','0','2',trade), reportStatement('20261103','102','154','50','1'));
  const r = await readReportXml(xml,{from:'20261101',to:'20261103'});
  assert.equal(r.overview.issue,null); assert.equal(r.overview.profit,'4'); assert.equal(r.overview.netFlow,'50'); assert.equal(r.overview.twr,'3.02');
  assert.equal(r.overview.mwr,'4'); // End-day deposit has zero weight.
  assert.equal(r.overview.points[0].date,'20261031');
  assert.equal(r.rows.filter(row=>row.section==='trades').length,1);
  assert.equal(r.overview.income.find(i=>i.key==='fee')!.amount,'-1');
  assert.equal(r.sections.find(s=>s.id==='positions')!.available,true);
  assert.equal(r.sections.find(s=>s.id==='positions')!.count,0);
  assert.ok(!JSON.stringify(r).includes('SYNTHETIC01'));
});
test('missing weekdays, NAV discontinuity and missing accruals make interval metrics unavailable, not zero', async () => {
  const cases=[reportXml(reportStatement('20261102'),reportStatement('20261104','102','104')),
    reportXml(reportStatement('20261102'),reportStatement('20261103','101','104')),
    reportXml(reportStatement('20261102').replace('interestAccruals="0"',''))];
  for (const xml of cases) {const r=await readReportXml(xml,{from:'20261102',to:'20261104'});assert.ok(r.overview.issue);assert.equal(r.overview.profit,null);assert.deepEqual(r.overview.points,[]);}
});
test('monthly statements remain readable with period overview unavailable and unknown content visible', async () => {
  const xml=reportXml(reportStatement('20261130','100','105').replace('fromDate="20261130"','fromDate="20261101"').replace('<Transfers/>','<Transfers><Transfer symbol="AAA" quantity="1"/></Transfers>'));
  const r=await readReportXml(xml,{from:'20261101',to:'20261130'});
  assert.match(r.overview.issue!,/按日/);assert.equal(r.overview.ending,'105');assert.ok(r.rows.some(row=>row.sourceSection==='Transfers'));
});
test('unsupported events are readable but isolate calculations, and unsafe/multi-account reports are rejected', async () => {
  const xml=reportXml(reportStatement('20261102').replace('<CorporateActions/>','<CorporateActions><CorporateAction symbol="AAA" quantity="1"/></CorporateActions>'));
  const r=await readReportXml(xml,{from:'20261102',to:'20261102'}); assert.match(r.overview.issue!,/隔离/);assert.equal(r.overview.profit,null);
  await assert.rejects(()=>readReportXml('<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]><FlexQueryResponse/>',{from:'20261101',to:'20261101'}));
  await assert.rejects(()=>readReportXml(reportXml(reportStatement('20261102'),reportStatement('20261103').replace('SYNTHETIC01','SYNTHETIC02')),{from:'20261102',to:'20261103'}));
});
test('rows support true empty versus missing sections, filters, paging, and expense drill-through', async () => {
  const records=Array.from({length:25},(_,i)=>trade.replace('test-1','test-'+i).replace('AAA',i===24?'BBB':'AAA')).join('');
  const r=await readReportXml(reportXml(reportStatement('20261102','100','102','0','2',records)),{from:'20261102',to:'20261102'});
  const query=(args:Record<string,string>)=>reportRows(r,new URLSearchParams(args));
  assert.equal(query({section:'trades'}).rows.length,20);assert.equal(query({section:'trades',page:'2'}).rows.length,5);
  assert.equal(query({section:'trades',q:'BBB'}).total,1);assert.equal(query({section:'trades',type:'BUY',currency:'USD'}).total,25);
  assert.equal(query({section:'income',group:'fee'}).total,25);
  assert.equal(query({section:'positions'}).available,true);
  const missing=await readReportXml(reportXml(reportStatement('20261102').replace('<OpenPositions/>','')),{from:'20261102',to:'20261102'});
  assert.equal(reportRows(missing,new URLSearchParams({section:'positions'})).available,false);
});
test('commission totals use the actual commission currency and never apply the option multiplier', async () => {
  const t=trade.replace('ibCommissionCurrency="USD"','ibCommissionCurrency="HKD"').replace('quantity="10"','quantity="-2" multiplier="200"');
  const xml=reportXml(reportStatement('20261102','100','102','0','2',t).replace('<ConversionRates/>','<ConversionRates><ConversionRate fromCurrency="HKD" toCurrency="USD" rate="0.125"/></ConversionRates>'));
  const r=await readReportXml(xml,{from:'20261102',to:'20261102'});assert.equal(r.overview.income.find(i=>i.key==='fee')!.amount,'-0.125');
});

test('commission FX uses only the effective date of the report row in either source order', async () => {
  const execution=trade.replace('ibCommission="-1" ibCommissionCurrency="USD"','ibCommission="-100" ibCommissionCurrency="HKD"');
  const rate=(day:string, value:string)=>`<ConversionRate fromCurrency="HKD" toCurrency="USD" rate="${value}" ${day ? 'reportDate="'+day+'"' : ''}/>`;
  const old=rate('20261030','0.1'), current=rate('20261102','0.125'), implicit=rate('','0.125');
  for (const rows of [old+current,current+old,old+implicit,implicit+old,old]) {
    const xml=reportXml(reportStatement('20261102','100','102','0','2',execution)
      .replace('<ConversionRates/>','<ConversionRates>'+rows+'</ConversionRates>'));
    const report=await readReportXml(xml,{from:'20261102',to:'20261102'});
    const fee=report.overview.income.find(i=>i.key==='fee')!;
    assert.equal(fee.amount,rows===old?null:'-12.5');
    assert.equal(Boolean(fee.issue),rows===old);
    assert.equal(report.overview.issue,null);
    assert.equal(report.overview.income.find(i=>i.key==='dividend')!.amount,'0');
  }
});

test('a cash transaction without currency stays readable and only its income category is unavailable', async () => {
  const statement = reportStatement('20261102').replace('<CashTransactions/>', `<CashTransactions>
    <CashTransaction type="Dividends" amount="80" fxRateToBase="0.125"/>
    <CashTransaction type="Broker Interest Received" amount="4" currency="USD"/>
    </CashTransactions>`);
  const range = {from:'20261102',to:'20261102'};
  const missing = await readReportXml(reportXml(statement), range);
  const row = missing.rows.find(item => item.type === 'Dividends')!;
  assert.equal(row.currency, ''); assert.equal(row.fields.amount, '80');
  assert.equal(missing.overview.income.find(item => item.key === 'dividend')?.amount, null);
  assert.match(missing.overview.income.find(item => item.key === 'dividend')!.issue!, /币种/);
  assert.equal(missing.overview.income.find(item => item.key === 'interest')?.amount, '4');
  const complete = await readReportXml(reportXml(statement.replace('amount="80"', 'currency="HKD" amount="80"')), range);
  assert.equal(complete.overview.income.find(item => item.key === 'dividend')?.amount, '10');
});
test('conflicting trade identifiers never overwrite source records or produce a passed total', async () => {
  const r=await readReportXml(reportXml(reportStatement('20261102','100','102','0','2',trade+trade.replace('tradePrice="12"','tradePrice="13"'))),{from:'20261102',to:'20261102'});
  assert.equal(r.rows.filter(x=>x.section==='trades').length,2);assert.ok(r.issues.length);assert.equal(r.overview.twr,null);
});
test('historical balances use only the latest eligible statement and same-date records keep their source order', async () => {
  const balance = (date:string,symbol:string) => reportStatement(date)
    .replace('<OpenPositions/>',`<OpenPositions><OpenPosition symbol="${symbol}" currency="USD"/></OpenPositions>`)
    .replace('<CashReport/>',`<CashReport><CashReportCurrency currency="USD" endingCash="1" description="${symbol}"/></CashReport>`);
  const records=Array.from({length:16},(_,i)=>trade.replace('test-1','test-'+i)).join('');
  const last=balance('20261103','CURRENT').replace('<Trades></Trades>','<Trades>'+records+trade.replace('test-1','test-0').replace('currency="USD" buySell="BUY"','buySell="BUY" currency="USD"')+'</Trades>');
  const r=await readReportXml(reportXml(balance('20261104','FUTURE'),last,balance('20261102','EARLIER')),{from:'20261102',to:'20261103'});
  assert.deepEqual(r.rows.filter(row=>row.section==='positions').map(row=>row.symbol),['CURRENT']);
  assert.deepEqual(r.rows.filter(row=>row.section==='cash').map(row=>row.fields.description),['CURRENT']);
  assert.deepEqual(r.rows.filter(row=>row.section==='trades').map(row=>row.fields.tradeID),Array.from({length:16},(_,i)=>'test-'+i));
  assert.ok(!r.issues.some(issue=>issue.includes('冲突')));
});
