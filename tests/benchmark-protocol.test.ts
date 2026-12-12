import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash, randomBytes} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import type {BenchmarkBatch} from '../backend/src/benchmarks';
import type {ComparisonSummary} from '../backend/src/performance-comparison';

test('benchmark service preserves complete revisions, rejects cross-scope access and protects comparison responses', {timeout: 30000}, async () => {
  const output = await build({entryPoints: ['backend/src/index.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['cloudflare:workers', 'node:*']});
  const token = randomBytes(32).toString('hex'), sha = (v: string) => createHash('sha256').update(v).digest('hex');
  const origin = 'http://127.0.0.1:8787';
  const worker = new Miniflare({modules: true, script: output.outputFiles[0].text, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], r2Buckets: ['BUCKET'], bindings: {LOCAL_DEVELOPMENT: '1', ACCESS_LOCAL_SETUP: '1', APP_ORIGIN: origin,
      MARKET_SERVICE_TOKEN_HASH: sha(token), SEED_SERVICE_TOKEN_HASH: sha('different-synthetic-seed')}});
  try {
    const db = await worker.getD1Database('DB'), bucket = await worker.getR2Bucket('BUCKET');
    for (const file of ['0000_confused_lady_deathstrike', '0001_bright_nicolaos', '0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {
      const sql = (await readFile(`drizzle/${file}.sql`, 'utf8')).replace(/--> statement-breakpoint/g, '');
      await db.batch(sql.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
    }
    const prices = [{date: '20260102', close: '100'}, {date: '20260105', close: '102'}, {date: '20260106', close: '105'}];
    const payload: BenchmarkBatch = {version: 1, source: 'futu-opend', currency: 'USD', priceType: 'unadjusted-close', collectedAt: new Date(Date.now() - 10000).toISOString(),
      calendar: {start: '20260102', end: '20260106', sessions: prices.map(p => p.date)}, series: ['SPY', 'QQQ'].map(symbol => ({symbol: symbol as 'SPY' | 'QQQ', prices: structuredClone(prices), actions: []}))};
    const machine = (path: string, body?: unknown, credential = token) => worker.dispatchFetch(origin + '/api/v1/' + path, {
      method: body === undefined ? 'GET' : 'POST', headers: {'X-Fomo-Service-Token': credential, 'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
    assert.equal((await machine('market/service/benchmarks', payload, 'b'.repeat(64))).status, 403);
    assert.equal((await machine('market/service/benchmarks', payload)).status, 200);
    const manifest = async () => JSON.parse((await db.prepare("SELECT value FROM app_state WHERE key='benchmark_history'").first<{value: string}>())!.value);
    const first = await manifest(); assert.ok(first.SPY.key && first.QQQ.key);
    const broken = structuredClone(payload); broken.collectedAt = new Date(Date.now() - 8000).toISOString(); broken.series[0].prices.splice(1, 1);
    const failed = await (await machine('market/service/benchmarks', broken)).json() as {series: {SPY: {available: boolean; issue: string}}};
    assert.equal(failed.series.SPY.available, true); assert.ok(failed.series.SPY.issue);
    assert.equal((await manifest()).SPY.key, first.SPY.key);
    assert.ok((await bucket.list({prefix: 'benchmarks/raw/'})).objects.length >= 2);
    const fixed = structuredClone(payload); fixed.collectedAt = new Date(Date.now() - 6000).toISOString(); fixed.series[0].prices[2].close = '106';
    assert.equal((await machine('market/service/benchmarks', fixed)).status, 200);
    const repaired = await manifest(); assert.notEqual(repaired.SPY.version, first.SPY.version); assert.equal(repaired.SPY.issue, null);
    // A delayed old response cannot roll the immutable active version backward.
    await machine('market/service/benchmarks', payload); assert.equal((await manifest()).SPY.version, repaired.SPY.version);
    assert.equal((await machine('performance')).status, 403);
    const cookieHeaders = {cookie: '__ibkr_local=1'};
    assert.equal((await worker.dispatchFetch(origin + '/api/v1/performance', {headers: cookieHeaders})).status, 423);
    const password = randomBytes(16).toString('hex');
    const setup = await worker.dispatchFetch(origin + '/api/v1/access/setup', {method: 'POST', headers: {...cookieHeaders, origin, 'X-Fomo-Request': '1', 'Content-Type': 'application/json'},
      body: JSON.stringify({password, confirmation: password, question: 'Synthetic question?', answer: randomBytes(16).toString('hex')})});
    assert.equal(setup.status, 200); const session = setup.headers.get('set-cookie')!.split(';')[0];
    const data = {status: 'passed', sources: [], days: [{date: '20260105', nav: '102', netFlow: '0', dailyTwr: '2'}, {date: '20260106', nav: '105', netFlow: '0', dailyTwr: '3'}]};
    await bucket.put('synthetic-snapshot', JSON.stringify(data));
    await db.prepare('INSERT INTO snapshots(id,object_key,as_of,version,created_at,source_hashes) VALUES(?,?,?,?,?,?)').bind('synthetic','synthetic-snapshot','20260106','test',new Date().toISOString(),'[]').run();
    await db.prepare("INSERT INTO app_state(key,value) VALUES('active_snapshot','synthetic')").run();
    const read = (query: string) => worker.dispatchFetch(origin + '/api/v1/performance?' + query, {headers: {cookie: '__ibkr_local=1; ' + session}});
    const comparison = await read('period=all&method=twr&snapshot=synthetic'); assert.equal(comparison.status, 200);
    assert.match(comparison.headers.get('cache-control')!, /no-store/);
    const result = await comparison.json() as ComparisonSummary;
    assert.equal(result.benchmarks.SPY.available, true); assert.equal(result.points.at(-1)!.SPY, '6');
    assert.equal((await read('snapshot=old')).status, 409); assert.equal((await read('period=bad')).status, 400);
    assert.equal((await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<{value: string}>())!.value, 'synthetic');
  } finally {await worker.dispose();}
});
