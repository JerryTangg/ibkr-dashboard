import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('hidden credential input never echoes malformed JSON or parser excerpts', () => {
  const secret = randomBytes(32).toString('hex');
  const code = "import {hiddenJson} from './scripts/private-input.mjs'; await hiddenJson('Hidden configuration'); console.log('accepted');";
  const invalid = spawnSync(process.execPath, ['--input-type=module', '-e', code], {input: '{"token":"' + secret, encoding: 'utf8', timeout: 5000});
  assert.notEqual(invalid.status, 0); assert.match(invalid.stderr, /Invalid hidden configuration/);
  assert.equal((invalid.stdout + invalid.stderr).includes(secret), false);
  const valid = spawnSync(process.execPath, ['--input-type=module', '-e', code], {input: JSON.stringify({token: secret}) + '\n', encoding: 'utf8', timeout: 5000});
  assert.equal(valid.status, 0); assert.match(valid.stdout, /accepted/); assert.equal((valid.stdout + valid.stderr).includes(secret), false);
});

test('seed CLI commits five reports within the service idempotency-key limit and retries consistently', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'fomo-seed-'));
  try {
    for (let i = 0; i < 5; i++) await writeFile(join(folder, `report-${i}.xml`), `synthetic-report-${i}`);
    const code = `
      import assert from 'node:assert/strict';
      import {createHash} from 'node:crypto';
      globalThis.fetch=async (url,init)=>{
        assert.equal(init.redirect,'error');
        if(url.includes('action=commit')){
          const {hashes,key}=JSON.parse(init.body);
          assert.equal(hashes.length,5);
          assert.ok(key.length<=200);
          console.log('commit-key:'+key);
          return Response.json({id:'synthetic-job',status:'queued'},{status:202});
        }
        if(url.includes('action=status'))return Response.json({job:{status:'published'}});
        return Response.json({hash:createHash('sha256').update(init.body).digest('hex'),duplicate:false});
      };
      process.argv=['node','scripts/seed.mjs','http://127.0.0.1:8787',process.argv[1]];
      await import('./scripts/seed.mjs');`;
    const run = () => spawnSync(process.execPath, ['--input-type=module', '-e', code, folder], {input: JSON.stringify({seed_token: randomBytes(32).toString('hex')}) + '\n', encoding: 'utf8', timeout: 5000});
    const first = run(), retry = run();
    for (const result of [first, retry]) {assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /published/);}
    assert.equal(first.stdout.match(/commit-key:(\S+)/)?.[1], retry.stdout.match(/commit-key:(\S+)/)?.[1]);
  } finally {await rm(folder, {recursive: true, force: true});}
});
