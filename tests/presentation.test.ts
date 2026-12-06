import test from 'node:test';
import assert from 'node:assert/strict';
import type {MarketView} from '../backend/src/market';
import {marketAvailability} from '../frontend/src/modules/shared/market-presentation';
import {beijingDate, beijingTime, reportMonthsAgo} from '../frontend/src/modules/shared/time';

const now = Date.parse('2026-12-05T16:00:00Z');
const view = {
  serverAt: new Date(now).toISOString(), collectorConnected: true,
  providers: {futu: {connected: true, message: '已连接'}, ibkr: {connected: false, message: '未连接'}},
  positions: [{provider: 'futu'}, {provider: 'report'}],
} as MarketView;

test('display dates cross midnight in Beijing, independently of the host timezone', () => {
  assert.equal(beijingDate(Date.parse('2026-12-05T15:59:59Z')), '2026.12.05');
  assert.equal(beijingDate(now), '2026.12.06');
  assert.match(beijingTime('2026-12-05T16:00:00Z'), /12\/06.*00:00:00/);
  assert.equal(beijingTime(null), '—');
});

test('chart month ranges clamp to the last calendar day across leap years and year boundaries', () => {
  assert.equal(reportMonthsAgo('20260331', 1), '20260228');
  assert.equal(reportMonthsAgo('20240331', 1), '20240229');
  assert.equal(reportMonthsAgo('20260131', 3), '20251031');
});

test('cached connected providers cannot authorize valuation after timeout, stale data, or collector loss', () => {
  assert.equal(marketAvailability(view, '', now).state, 'online');
  const legacy = {...view, providers: {futu: {connected: false, message: ''}, ibkr: {connected: true, message: ''}}};
  assert.equal(marketAvailability(legacy, '', now).state, 'offline');
  for (const result of [
    marketAvailability(view, 'request failed', now),
    marketAvailability(view, '', now + 20001),
    marketAvailability({...view, collectorConnected: false}, '', now),
    marketAvailability({...view, serverAt: 'invalid'}, '', now),
  ]) {
    assert.equal(result.usable, false);
    assert.notEqual(result.state, 'online');
  }
  assert.equal(marketAvailability(null, '', now).state, 'waiting');
});
