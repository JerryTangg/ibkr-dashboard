import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomBytes, scryptSync} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';

test('hosted provisioning binds the owner and origin, copies hashes only and never reopens setup', {timeout: 30000}, async () => {
  const output = await build({entryPoints: ['backend/src/index.ts'], bundle: true, write: false, format: 'esm', platform: 'node', external: ['cloudflare:workers', 'node:*']});
  const secret = () => randomBytes(32).toString('hex');
  const hash = (value: string) => {const salt = secret(); return `scrypt$32768$8$3$${salt}$${scryptSync(value, salt, 32, {N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024}).toString('hex')}`;};
  const password = secret(), owner = 'synthetic-hosted-owner', origin = 'https://private.test';
  const provision = {origin, owner_id: owner, password_hash: hash(password), answer_hash: hash(secret()), question: 'Synthetic recovery question?', version: secret()};
  const options = {modules: true as const, script: output.outputFiles[0].text, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'], r2Buckets: ['BUCKET'], bindings: {ACCESS_PROVISIONING: JSON.stringify(provision)}};
  const worker = new Miniflare(options);
  try {
    let db = await worker.getD1Database('DB');
    const sql = await readFile('drizzle/0002_access.sql', 'utf8');
    await db.batch(sql.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
    const status = (actor = owner, base = origin) => worker.dispatchFetch(base + '/api/v1/access/status', {headers: actor ? {'oai-authenticated-user-id': actor} : {}});
    assert.equal((await status('')).status, 401);
    assert.equal((await status('different-owner')).status, 200);
    assert.equal((await status(owner, 'https://other.test')).status, 200);
    assert.equal(await db.prepare('SELECT id FROM access_config').first(), null);
    const responses = await Promise.all([status(), status()]);
    for (const response of responses) {assert.equal(response.status, 200); assert.deepEqual(await response.json(), {unlocked: false, initialized: true});}
    const stored = await db.prepare('SELECT * FROM access_config').first();
    assert.equal(stored!.owner_id, owner); assert.equal(stored!.password_hash, provision.password_hash);
    assert.ok(!JSON.stringify(stored).includes(password));
    assert.equal((await db.prepare('SELECT * FROM access_sessions').all()).results.length, 0);
    const login = await worker.dispatchFetch(origin + '/api/v1/access/login', {method: 'POST', headers: {'oai-authenticated-user-id': owner, origin, 'X-Fomo-Request': '1', 'Content-Type': 'application/json'}, body: JSON.stringify({password})});
    assert.equal(login.status, 200); assert.match(login.headers.get('set-cookie')!, /^__Host-fomo_access=.*; Secure$/);
    const nextVersion = secret();
    await db.prepare('UPDATE access_config SET version=?').bind(nextVersion).run();
    await status();
    assert.equal((await db.prepare('SELECT version FROM access_config').first())!.version, nextVersion);
    await db.prepare('DELETE FROM access_config').run();
    assert.equal((await status()).status, 503);
    assert.equal(await db.prepare('SELECT id FROM access_config').first(), null);
    await db.prepare('DELETE FROM access_bootstrap').run();
    await worker.setOptions({...options, bindings: {ACCESS_PROVISIONING: JSON.stringify({...provision, owner_id: 'local_owner'})}});
    db = await worker.getD1Database('DB');
    assert.equal((await status('local_owner')).status, 503);
    assert.equal(await db.prepare('SELECT id FROM access_config').first(), null);
  } finally {await worker.dispose();}
});
