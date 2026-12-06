import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';

test('hidden credential input never echoes malformed JSON or parser excerpts', () => {
  const secret = randomBytes(32).toString('hex');
  const code = "import {hiddenJson} from './scripts/private-input.mjs'; await hiddenJson('Hidden configuration'); console.log('accepted');";
  const invalid = spawnSync(process.execPath, ['--input-type=module', '-e', code], {input: '{"token":"' + secret, encoding: 'utf8', timeout: 5000});
  assert.notEqual(invalid.status, 0); assert.match(invalid.stderr, /Invalid hidden configuration/);
  assert.equal((invalid.stdout + invalid.stderr).includes(secret), false);
  const valid = spawnSync(process.execPath, ['--input-type=module', '-e', code], {input: JSON.stringify({token: secret}) + '\n', encoding: 'utf8', timeout: 5000});
  assert.equal(valid.status, 0); assert.match(valid.stdout, /accepted/); assert.equal((valid.stdout + valid.stderr).includes(secret), false);
});
