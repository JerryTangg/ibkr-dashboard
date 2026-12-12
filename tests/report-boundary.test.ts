import test from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import {weekendStatements} from './fixtures/performance';
import {cashXml} from './fixtures/ledger';
import {parseSource, replay} from '../backend/src/accounting';
import {readReportXml, reportMetadata} from '../backend/src/reports';
import {comparePerformance} from '../backend/src/performance-comparison';
import {withSnapshotBoundary} from '../backend/src/report-boundary';

test('chart-matched report uses the verified prior valuation while independent reading keeps its explicit boundary', async () => {
  const statements = weekendStatements(), wrap = (s: string[]) => '<FlexQueryResponse><FlexStatements>' + s.join('') + '</FlexStatements></FlexQueryResponse>';
  const snapshot = replay([await parseSource(new TextEncoder().encode(wrap(statements)), 'synthetic.xml')]);
  const chart = comparePerformance({id: 'synthetic', data: snapshot}, '110', '1m', 'mwr', {series: {}, issues: {}});
  const original = reportMetadata(await readReportXml(wrap(statements.slice(1)), chart.reportRanges.return!)), before = JSON.stringify(original);
  assert.equal(new Decimal(original.overview.mwr!).toFixed(6), '9.672387');
  assert.equal(original.overview.openingDate, '20260104');
  const matched = withSnapshotBoundary(original, snapshot);
  assert.equal(new Decimal(matched.overview.mwr!).toFixed(6), '9.954751');
  assert.equal(matched.overview.mwr, chart.points.at(-1)!.account);
  assert.equal(matched.overview.openingDate, '20260102');
  assert.equal(matched.overview.openingBasis, 'previous-valuation');
  assert.equal(JSON.stringify(original), before);
  const changed = structuredClone(snapshot); changed.days[1].netFlow = '100.02';
  assert.throws(() => withSnapshotBoundary(original, changed), {code: 'REPORT_SOURCE_MISMATCH'});
  const first = {...snapshot, days: snapshot.days.slice(1)};
  assert.throws(() => withSnapshotBoundary(original, first), {code:'SNAPSHOT_OPENING_UNAVAILABLE'});
  const linked = withSnapshotBoundary(original, {...first, opening:'110'});
  assert.equal(linked.overview.mwr, original.overview.mwr);
  assert.equal(linked.overview.openingBasis, 'previous-calendar-day');
  assert.equal(linked.overview.openingDate, '20260104');
});

test('first-day matching verifies the opening and uses the same unrounded NAV as the chart', async () => {
  const source = cashXml('20261102','0','<CashTransaction transactionID="interest" type="Broker Interest Received" settleDate="20261102" reportDate="20261102" currency="USD" amount="0.004"/>')
    .replaceAll('="100"','="0.01"').replace('endingCash="0.01"','endingCash="0.014"').replace('endingSettledCash="0.01"','endingSettledCash="0.014"');
  const data = replay([await parseSource(new TextEncoder().encode(source), 'synthetic.xml')]);
  const chart = comparePerformance({id:'s', data}, '0.01', 'all', 'mwr', {series:{}, issues:{}});
  const report = reportMetadata(await readReportXml(source, chart.reportRanges.return!));
  assert.throws(() => withSnapshotBoundary(report, {...data, opening:'200'}), {code:'REPORT_SOURCE_MISMATCH'});
  const matched = withSnapshotBoundary(report, {...data, opening:'0.01'});
  assert.equal(matched.overview.mwr, '40');
  assert.equal(matched.overview.profit, '0.004');
  assert.equal(matched.overview.mwr, chart.points.at(-1)?.account);
  assert.equal(matched.overview.ending, chart.points.at(-1)?.nav);
  assert.equal(report.overview.mwr, '0');
  assert.equal(report.overview.profit, '0');
});

test('evidence of conflicting amounts remains a mismatch even when other indicators are incomplete', async () => {
  const xml=cashXml(), snapshot=replay([await parseSource(new TextEncoder().encode(xml),'test.xml')]);
  const broken=xml.replace('depositsWithdrawals="0"','depositsWithdrawals="10"');
  const report=reportMetadata(await readReportXml(broken,{from:'20261102',to:'20261102'}));
  assert.ok(report.overview.issue);
  assert.throws(()=>withSnapshotBoundary(report,{...snapshot,opening:'100'}),{code:'REPORT_SOURCE_MISMATCH'});
});
