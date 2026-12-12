import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createHash, randomBytes, scryptSync} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
test('Workers access and service protocol (isolated D1/R2, synthetic credentials)', {timeout: 90000}, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'fomo-access-'));
  const output = await build({entryPoints: ['backend/src/index.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['cloudflare:workers', 'node:*'], target: 'es2022'});
  const market = randomBytes(32).toString('hex'), seed = randomBytes(32).toString('hex');
  const options = {modules: true as const, script: output.outputFiles[0].text, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], d1Databases: {DB: 'access-protocol'}, r2Buckets: ['BUCKET'], d1Persist: resolve(folder), bindings: {LOCAL_DEVELOPMENT: '1', ACCESS_LOCAL_SETUP: '1', APP_ORIGIN: 'http://127.0.0.1:5175', MARKET_SERVICE_TOKEN_HASH: sha(market), SEED_SERVICE_TOKEN_HASH: sha(seed)}};
  const worker = new Miniflare(options);
  t.after(async () => {await worker.dispose(); await rm(folder, {recursive: true, force: true});});
  let db = await worker.getD1Database('DB');
  for (const file of ['0000_confused_lady_deathstrike', '0001_bright_nicolaos', '0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']) {
    const sql = (await readFile(`drizzle/${file}.sql`, 'utf8')).replace(/--> statement-breakpoint/g, '');
    await db.batch(sql.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  }
  const password = randomBytes(16).toString('hex'), answer = randomBytes(16).toString('hex');
  const setup = {password, confirmation: password, question: 'Synthetic private recovery prompt?', answer};
  let session = '', csrf = '';
  async function request(path: string, {method = 'GET', cookie = '', body, headers = {}, remote = false, signedIn = true}: {method?: string; cookie?: string; body?: unknown; headers?: Record<string, string>; remote?: boolean; signedIn?: boolean} = {}) {
    return worker.dispatchFetch(`${remote ? 'https://private.test' : 'http://127.0.0.1:8787'}/api/v1/${path}`, {
      method, headers: {...(signedIn ? remote ? {'oai-authenticated-user-id': 'local_owner'} : {cookie: '__ibkr_local=1' + (cookie ? '; ' + cookie : '')} : {}), ...(method === 'POST' ? {origin: remote ? 'https://private.test' : 'http://127.0.0.1:5175', 'X-Fomo-Request': '1', 'Content-Type': 'application/json'} : {}), ...headers}, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  const post = (path: string, body: unknown, extra = {}) => request(path, {method: 'POST', body, ...extra});
  async function login() {
    const response = await post('access/login', {password}); assert.equal(response.status, 200);
    session = response.headers.get('set-cookie')!.split(';')[0]; csrf = (await response.json() as {csrf: string}).csrf;
  }
  {
    await t.test('same platform identity alone cannot read any business route or download', async () => {
      assert.equal((await request('data', {signedIn: false, headers: {'oai-authenticated-user-id': 'spoof'}})).status, 401);
      for (const path of ['data', 'performance?period=all&method=twr', 'status', 'market', 'connection', 'export', 'sources/' + 'a'.repeat(64), 'future-sensitive-route']) assert.equal((await request(path)).status, 423, path);
      for (const path of ['connection', 'connection/disconnect', 'sync', 'sources', 'imports', 'imports/00000000-0000-4000-8000-000000000000/resume', 'rollback']) assert.equal((await post(path, {})).status, 423, path);
      const state = await (await request('access/status')).json(); assert.deepEqual(state, {unlocked: false, initialized: false, setupAllowed: true});
      const remote = await (await request('access/status', {remote: true})).json(); assert.deepEqual(remote, {unlocked: false, initialized: false, setupAllowed: false});
      assert.equal((await post('access/setup', setup, {remote: true})).status, 403);
    });
    await t.test('concurrent first setup has one winner, salted native scrypt and no plaintext storage', async () => {
      assert.equal((await post('access/setup', {...setup, confirmation: 'different'})).status, 400);
      const start = performance.now();
      const responses = await Promise.all([post('access/setup', setup), post('access/setup', setup)]);
      const workerdTime = performance.now() - start;
      assert.equal(responses.filter(r => r.status === 200).length, 1);
      assert.ok(responses.some(r => [403, 409].includes(r.status)));
      const response = responses.find(r => r.status === 200)!;
      session = response.headers.get('set-cookie')!.split(';')[0]; csrf = (await response.json() as {csrf: string}).csrf;
      const row = await db.prepare('SELECT * FROM access_config').first();
      assert.match(String(row!.password_hash), /^scrypt\$32768\$8\$3\$/); assert.notEqual(row!.password_hash, row!.answer_hash);
      const parts = String(row!.password_hash).split('$');
      assert.equal(scryptSync(password, parts[4], 32, {N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024}).toString('hex'), parts[5], 'workerd output matches independent Node scrypt');
      const serialized = JSON.stringify(row); assert.ok(!serialized.includes(password)); assert.ok(!serialized.includes(answer));
      const stored = await db.prepare('SELECT * FROM access_sessions').all(); assert.ok(!JSON.stringify(stored).includes(session.split('=')[1]));
      assert.equal((await request('data', {cookie: session})).status, 200);
      t.diagnostic(`workerd concurrent setup wall time: ${Math.round(workerdTime)} ms (two contenders, four scrypt operations; local CPU limit not enforced)`);
    });
    await t.test('initialization cannot be repeated; mutations enforce origin and session CSRF', async () => {
      assert.equal((await post('access/setup', setup)).status, 403);
      assert.equal((await post('access/activity', {}, {cookie: session})).status, 403);
      assert.equal((await post('access/activity', {}, {cookie: session, headers: {'X-Fomo-CSRF': csrf, origin: 'https://evil.test'}})).status, 403);
      assert.equal((await post('access/activity', {}, {cookie: session, headers: {'X-Fomo-CSRF': csrf, 'Sec-Fetch-Site': 'cross-site'}})).status, 403);
      assert.equal((await post('access/activity', {}, {cookie: session, headers: {'X-Fomo-CSRF': csrf}})).status, 200);
      assert.equal((await request('data', {cookie: session, headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 423);
      const other = await request('access/status', {remote: true, headers: {'oai-authenticated-user-id': 'another-owner', cookie: '__Host-fomo_access=' + session.split('=')[1]}}); assert.equal(other.status, 423);
      assert.equal((await request('data', {cookie: session + '; ' + session})).status, 423);
      const remoteLogin = await post('access/login', {password}, {remote: true}); assert.equal(remoteLogin.status, 200);
      assert.match(remoteLogin.headers.get('set-cookie')!, /^__Host-fomo_access=/); assert.match(remoteLogin.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
    });
    await t.test('polls do not renew idle time; idle and absolute deadlines cannot be resurrected', async () => {
      await db.prepare('UPDATE access_sessions SET last_active_at=?').bind(Date.now() - 60000).run();
      const before = await db.prepare('SELECT last_active_at FROM access_sessions').first();
      for (const path of ['data', 'status', 'market', 'access/status']) assert.equal((await request(path, {cookie: session})).status, 200);
      assert.deepEqual(await db.prepare('SELECT last_active_at FROM access_sessions').first(), before);
      await db.prepare('UPDATE access_sessions SET last_active_at=?').bind(Date.now() - 900001).run();
      assert.equal((await request('export', {cookie: session})).status, 423);
      assert.equal((await post('access/activity', {}, {cookie: session, headers: {'X-Fomo-CSRF': csrf}})).status, 423);
      await login();
      await db.prepare('UPDATE access_sessions SET created_at=?,last_active_at=?').bind(Date.now() - 28800001, Date.now()).run();
      assert.equal((await request('data', {cookie: session})).status, 423);
      await login();
      const response = await request('data', {cookie: session}); assert.match(response.headers.get('cache-control')!, /no-store/); assert.ok(response.headers.get('X-Fomo-Expires-At'));
    });
    await t.test('machine credentials are scoped and service routes cannot bypass access gate', async () => {
      async function machine(path: string, token = '', method = 'GET', origin = false) {
        return worker.dispatchFetch('http://127.0.0.1:8787/api/v1/' + path, {method, headers: {...(token ? {'X-Fomo-Service-Token': token} : {}), ...(origin ? {Origin: 'http://127.0.0.1:5175'} : {})}});
      }
      for (const path of ['market/service/manifest', 'market/service/quotes', 'market/service/benchmarks', 'market/service/status']) assert.equal((await machine(path)).status, 403);
      assert.equal((await machine('seed?action=status', '', 'POST')).status, 403);
      assert.equal((await machine('market/service/manifest', seed)).status, 403);
      assert.equal((await machine('seed?action=status', market, 'POST')).status, 403);
      assert.equal((await machine('market/service/manifest', market, 'GET', true)).status, 403);
      assert.equal((await machine('market/service/manifest', market)).status, 200);
      assert.deepEqual(await (await machine('market/service/health', market)).json(), {authorized: true});
      assert.equal((await machine('market/service/status', market)).status, 404);
      const status = await machine('seed?action=status', seed, 'POST'); assert.deepEqual(await status.json(), {job: null});
      for (const path of ['data', 'export', 'access/setup', 'access/reset', 'sources/' + 'a'.repeat(64)]) assert.equal((await machine(path, market)).status, 403);
      assert.equal((await request('data', {cookie: session, headers: {'X-Fomo-Service-Token': market}})).status, 403);
    });
    await t.test('wrong answer cannot change password; successful reset revokes every old session', async () => {
      const before = await db.prepare('SELECT version,password_hash FROM access_config').first();
      assert.equal((await post('access/reset', {...setup, answer: 'incorrect answer'})).status, 401);
      assert.deepEqual(await db.prepare('SELECT version,password_hash FROM access_config').first(), before);
      const old = session; await login(); const second = session;
      const next = randomBytes(16).toString('hex');
      const response = await post('access/reset', {answer, password: next, confirmation: next}); assert.equal(response.status, 200);
      assert.equal((await request('data', {cookie: old})).status, 423); assert.equal((await request('data', {cookie: second})).status, 423);
      assert.equal((await post('access/login', {password})).status, 401);
      const good = await post('access/login', {password: next}); assert.equal(good.status, 200);
      session = good.headers.get('set-cookie')!.split(';')[0]; csrf = (await good.json() as {csrf: string}).csrf;
      assert.equal((await post('access/revoke', {}, {cookie: session, headers: {'X-Fomo-CSRF': csrf}})).status, 200);
      assert.equal((await request('data', {cookie: session})).status, 423);
    });
    await t.test('rate reservations are durable across worker reloads and parallel attempts', async () => {
      await db.prepare('DELETE FROM access_attempts').run();
      // Invalid types also reserve a persistent attempt, without paying scrypt cost.
      const attempts = await Promise.all(Array.from({length: 12}, () => post('access/login', {password: null})));
      assert.equal(attempts.filter(r => r.status === 401).length, 10); assert.equal(attempts.filter(r => r.status === 429).length, 2);
      await worker.setOptions(options); db = await worker.getD1Database('DB');
      const response = await post('access/login', {password: null}); assert.equal(response.status, 429); assert.ok(Number(response.headers.get('retry-after')) > 0);
      assert.equal((await post('access/reset', {answer: null})).status, 401);
      for (let i = 0; i < 4; i++) await post('access/reset', {answer: null});
      assert.equal((await post('access/reset', {answer: null})).status, 429);
    });
    await t.test('deleting configuration cannot reopen initialization; missing storage fails closed', async () => {
      await db.prepare('DELETE FROM access_config').run(); await db.prepare('DELETE FROM access_attempts').run();
      assert.deepEqual(await (await request('access/status')).json(), {unlocked: false, initialized: false, setupAllowed: false});
      assert.equal((await post('access/setup', setup)).status, 403);
      for (let i = 0; i < 4; i++) await post('access/setup', setup);
      assert.equal((await post('access/setup', setup)).status, 429);
      await db.prepare('DROP TABLE access_config').run();
      assert.equal((await request('access/status')).status, 503);
      assert.equal((await request('data', {cookie: session})).status, 503);
    });
  }
});
