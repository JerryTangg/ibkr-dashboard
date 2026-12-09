import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSource, replay} from '../backend/src/accounting';

import {cashXml} from './fixtures/ledger';

test('a false external net flow is quarantined despite matching cash and NAV', async () => {
  const snapshot = replay([await parseSource(new TextEncoder().encode(cashXml('20261102', '25')), 'synthetic.xml')]);
  assert.equal(snapshot.status, 'quarantined');
  assert.equal(snapshot.checks.external_net_flow.exceptions, 1);
});

import {externalNetFlow, flowMatches, FlowError} from '../backend/src/external-flow';
import {readReportXml} from '../backend/src/reports';
const entry = (extra = {}) => ({type:'Deposits/Withdrawals', currency:'USD', amount:'30', ...extra});
test('external flows use signed amounts and each transaction exchange rate on its report date', () => {
  assert.equal(externalNetFlow('20261102','USD',[entry(),entry({amount:'-10',settleDate:'20261104'}),entry({currency:'HKD',amount:'80',fxRateToBase:'0.125'})]),'30');
  assert.equal(externalNetFlow('20261102','USD',[entry({type:'Dividends'})]),'0');
  assert.equal(externalNetFlow('20261102','USD',[]),'0');
  for (const rows of [undefined,[entry({type:'New type'})],[entry({currency:''})],[entry({currency:'HKD'})],
    [entry({currency:'HKD',fxRateToBase:'0'})],[entry({amount:'NaN'})],[entry({reportDate:'20261103'})],
    [entry({transactionID:'1'}),entry({transactionID:'1'})]]) assert.throws(()=>externalNetFlow('20261102','USD',rows),FlowError);
  assert.equal(flowMatches('0','0.01'),true); assert.equal(flowMatches('0','0.010001'),false);
});
test('reports keep NAV and TWR while invalidating flow-dependent figures', async () => {
  const r=await readReportXml(cashXml('20261102','25'),{from:'20261102',to:'20261102'});
  assert.match(r.overview.issue!,/入出金/);
  assert.equal(r.overview.netFlow,null); assert.equal(r.overview.profit,null); assert.equal(r.overview.mwr,null);
  assert.equal(r.overview.ending,'100'); assert.equal(r.overview.twr,'0');
  assert.ok(r.overview.points.every(p=>p.mwr===null));
});

test('an unrecognized cash type cannot produce a classified income total', async () => {
  const record='<CashTransaction transactionID="new-kind" type="Special Dividend Adjustment" currency="USD" amount="5"/>';
  for (const interval of [false,true]) {
    const xml=cashXml('20261102','0',record).replace('fromDate="20261102"',interval?'fromDate="20261101"':'fromDate="20261102"');
    const report=await readReportXml(xml,{from:interval?'20261101':'20261102',to:'20261102'});
    assert.equal(report.rows.find(row=>row.fields.transactionID==='new-kind')?.fields.amount,'5');
    if (!interval) assert.equal(report.overview.twr,'0');
    assert.equal(report.overview.netFlow,null);
    assert.ok(report.overview.income.every(category=>category.amount===null),'daily and interval income classifications reject unknown cash types');
  }
});
