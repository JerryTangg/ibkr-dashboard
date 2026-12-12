import test from 'node:test';
import assert from 'node:assert/strict';
import {createStrikeDistanceFixture} from './fixtures/option-strike-distance';
import {findInstrument} from '../backend/src/watchlist/catalog';
import type {QuoteBatch} from '../backend/src/market';
import type {StrikeDistanceResponse} from '../backend/src/option-strike-distance/types';

test('private strike-distance API binds snapshot and contracts, changes independent sources, and leaves ledger, summary and subscriptions intact', {timeout: 40000}, async () => {
  const f = await createStrikeDistanceFixture();
  const path = `options/strike-distance?snapshot=${f.snapshotId}&conids=101,102`;
  const read = async () => {const r = await f.get(path); assert.equal(r.status, 200); assert.match(r.headers.get('cache-control') || '', /no-store/); return await r.json() as StrikeDistanceResponse;};
  const save = async (key: string, value: unknown) => f.db.prepare('INSERT INTO app_state VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, JSON.stringify(value)).run();
  try {
    assert.equal((await f.get(path, {cookie: ''})).status, 423);
    assert.equal((await f.get(path, {'oai-authenticated-user-id': ''})).status, 401);
    assert.equal((await f.get(path, {'x-fomo-service-token': 'synthetic'})).status, 403);
    for (const query of ['', '?conids=101', `?snapshot=${f.snapshotId}&conids=101,101`, `?snapshot=${f.snapshotId}&conids=1`,
      `?snapshot=${f.snapshotId}&conids=101&url=https://example.test`, `?snapshot=${f.snapshotId}&conids=101&conids=102`,
      `?snapshot=${f.snapshotId}&conids=${Array.from({length: 21}, (_, i) => 101 + i).join(',')}`])
      assert.equal((await f.get('options/strike-distance' + query)).status, 400, query);
    assert.equal((await f.get('options/strike-distance?snapshot=old&conids=101')).status, 409);
    const ledger = await (await f.bucket.get('earnings.json'))!.text();
    const summary = await (await f.get(`data?view=options&snapshot=${f.snapshotId}`)).json() as {optionsSummary: unknown};
    let result = await read();
    assert.deepEqual(result.items.map(i => [i.quote?.source, i.moneyness, i.amount, i.display?.percent]),
      [['report', 'otm', '4', '3.85'], ['report', 'itm', '4', '3.85']]);
    assert.ok(result.items.every(i => i.quote?.at === null && i.quote?.reportDate === '2026-12-09'));
    const at = new Date().toISOString();
    const live: QuoteBatch = {version: 1, snapshotId: f.snapshotId, collectedAt: at,
      providers: {futu: {connected: true, message: 'Synthetic'}, ibkr: {connected: false, message: 'disabled'}},
      quotes: [{conid: '1', provider: 'futu', sourceCode: 'US.MSFT', mode: 'realtime', market: 'open', last: {price: '104', at, timeBasis: 'exchange'}, bid: null, ask: null, error: null}]};
    await save('market_quotes', live);
    result = await read(); assert.ok(result.items.every(i => i.quote?.status === 'realtime' && i.quote?.source === 'holding'));
    const listing = findInstrument('NASDAQ:MSFT')!;
    const saved = {revision: 1, items: [listing]};
    await save('watchlist:owner:synthetic-earnings-owner', saved);
    const watch = {last: '96', previous: null, change: null, percent: null, volume: null, turnover: null, at, observed: at, status: 'snapshot'};
    await save('watchquote:NASDAQ:MSFT', watch);
    await save('market_quotes', {...live, collectedAt: new Date(Date.now() - 46000).toISOString()});
    result = await read();
    assert.deepEqual(result.items.map(i => [i.quote?.source, i.quote?.status, i.moneyness, i.display?.percent]),
      [['watchlist', 'snapshot', 'itm', '4.17'], ['watchlist', 'snapshot', 'otm', '4.17']]);
    await save('watchquote:NASDAQ:MSFT', {...watch, at: new Date(Date.now() - 1200001).toISOString()});
    result = await read(); assert.ok(result.items.every(i => i.quote?.source === 'report'));
    await save('market_quotes', {...live, quotes: [{...live.quotes[0], mode: 'delayed_frozen', market: 'closed'}]});
    result = await read(); assert.ok(result.items.every(i => i.quote?.status === 'delayed' && i.quote?.mode === 'delayed_frozen' && i.quote?.market === 'closed'));
    await save('market_quotes', 'malformed');
    result = await read(); assert.ok(result.items.every(i => i.quote?.source === 'report'));
    assert.equal(await (await f.bucket.get('earnings.json'))!.text(), ledger);
    const after = await (await f.get(`data?view=options&snapshot=${f.snapshotId}`)).json() as {optionsSummary: unknown};
    assert.deepEqual(after.optionsSummary, summary.optionsSummary);
    assert.deepEqual(JSON.parse((await f.db.prepare('SELECT value FROM app_state WHERE key=?').bind('watchlist:owner:synthetic-earnings-owner').first<{value: string}>())!.value), saved);
    assert.equal(await f.db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<string>('value'), f.snapshotId);
  } finally {await f.mf.dispose();}
});

test('option-only API gives per-contract missing states and reuses only an already-saved uniquely mapped quote', {timeout: 30000}, async () => {
  const f = await createStrikeDistanceFixture({includeStock: false});
  try {
    const path = `options/strike-distance?snapshot=${f.snapshotId}&conids=101,102`;
    let result = await (await f.get(path)).json() as StrikeDistanceResponse;
    assert.ok(result.items.every(i => i.status === 'quote_unavailable' && i.quote === null && /没有该正股持仓/.test(i.reason!)));
    const item = findInstrument('NASDAQ:MSFT')!;
    await f.db.prepare('INSERT INTO app_state VALUES(?,?)').bind('watchlist:owner:synthetic-earnings-owner', JSON.stringify({revision: 1, items: [item]})).run();
    await f.db.prepare('INSERT INTO app_state VALUES(?,?)').bind('watchquote:NASDAQ:MSFT', JSON.stringify({last: '104', at: new Date().toISOString(), status: 'delayed'})).run();
    result = await (await f.get(path)).json() as StrikeDistanceResponse;
    assert.ok(result.items.every(i => i.status === 'ready' && i.quote?.source === 'watchlist' && i.quote.status === 'delayed'));
    const manifest = await (await f.get('market')).json() as {positions: {conid: string}[]};
    assert.deepEqual(manifest.positions.map(i => i.conid), ['101', '102']);
  } finally {await f.mf.dispose();}
});

test('missing original contract context stays isolated while the positions page remains readable', {timeout: 30000}, async () => {
  const f = await createStrikeDistanceFixture();
  try {
    const sources = await f.db.prepare('SELECT object_key FROM sources').all<{object_key: string}>();
    for (const source of sources.results) await f.bucket.delete(source.object_key);
    const result = await (await f.get(`options/strike-distance?snapshot=${f.snapshotId}&conids=101,102`)).json() as StrikeDistanceResponse;
    assert.ok(result.items.every(i => i.status === 'contract_unverified' && i.quote === null));
    assert.equal((await f.get(`data?view=positions&snapshot=${f.snapshotId}`)).status, 200);
  } finally {await f.mf.dispose();}
});
