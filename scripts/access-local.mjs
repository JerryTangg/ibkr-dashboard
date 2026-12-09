// Local provisioning only. Never reads or sets the visitor's password/answer.
import {readFile, writeFile, mkdir, chmod, open, access} from 'node:fs/promises';
import {randomBytes, createHash} from 'node:crypto';
import {execFileSync, spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = resolve(root, 'private/access-runtime'), credentialFile = resolve(runtime, 'machine.json');
const sha = value => createHash('sha256').update(value).digest('hex');
const mode = process.argv[2];
if (!['prepare', 'collector', 'benchmarks', 'watchlist'].includes(mode)) throw Error('Usage: node scripts/access-local.mjs prepare|collector|benchmarks|watchlist [--python <venv-python>]');
if (mode === 'prepare') {
  await mkdir(runtime, {recursive: true, mode: 0o700}); await chmod(runtime, 0o700);
  let credentials;
  try {credentials = JSON.parse(await readFile(credentialFile, 'utf8'));}
  catch (error) {if (error.code !== 'ENOENT') throw Error('Local machine configuration cannot be read');}
  const varsFile = resolve(root, 'backend/.dev.vars');
  let vars = ''; try {vars = await readFile(varsFile, 'utf8');} catch (error) {if (error.code !== 'ENOENT') throw error;}
  if (!credentials && /^(MARKET|SEED)_SERVICE_TOKEN_HASH=/m.test(vars)) throw Error('Existing machine hashes require their original private credential file; refusing rotation');
  if (!credentials) {
    credentials = {market_token: randomBytes(32).toString('hex'), seed_token: randomBytes(32).toString('hex')};
    await writeFile(credentialFile, JSON.stringify(credentials), {mode: 0o600, flag: 'wx'});
  }
  for (const [field, name] of [['market_token', 'MARKET_SERVICE_TOKEN_HASH'], ['seed_token', 'SEED_SERVICE_TOKEN_HASH']]) {
    if (!/^[a-f0-9]{64}$/.test(credentials[field] || '')) throw Error('Invalid local machine configuration');
    const hash = sha(credentials[field]), pattern = new RegExp('^' + name + '=(.*)$', 'm'), existing = vars.match(pattern);
    if (existing && existing[1].trim().replace(/^['"]|['"]$/g, '') !== hash) throw Error('Machine hash mismatch; refusing to overwrite a credential');
    if (!existing) vars += (vars.endsWith('\n') || !vars ? '' : '\n') + `${name}=${hash}\n`;
  }
  await writeFile(varsFile, vars, {mode: 0o600}); await chmod(varsFile, 0o600); await chmod(credentialFile, 0o600);
  execFileSync(process.execPath, ['--import', './scripts/sites-env.mjs', './node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'site-creator-d1', '--local', '--config', 'backend/wrangler.jsonc', '--persist-to', '.wrangler/state', '--file', 'drizzle/0002_access.sql'], {cwd: root, stdio: 'pipe'});
  console.log('Local access tables and scoped machine credentials are ready. No visitor password was set.');
} else {
  const credentials = JSON.parse(await readFile(credentialFile, 'utf8'));
  if (!/^[a-f0-9]{64}$/.test(credentials.market_token || '')) throw Error('Run access:prepare first');
  const health = await fetch('http://127.0.0.1:8787/api/v1/market/service/health', {headers: {'X-Fomo-Service-Token': credentials.market_token}, redirect: 'error', signal: AbortSignal.timeout(5000)});
  if (!health.ok) throw Error('Restart the local backend to load the scoped credential before starting the collector');
  const pythonIndex = process.argv.indexOf('--python');
  const python = pythonIndex >= 0 ? process.argv[pythonIndex + 1] : resolve(root, 'private/collector-venv/bin/python');
  await access(python);
  const log = await open(resolve(runtime, 'collector.log'), 'a', 0o600);
  const child = spawn(python, [mode === 'benchmarks' ? 'collector/benchmark_feed.py' : 'collector/market_collector.py', ...(mode === 'watchlist' ? ['--watchlist-only'] : [])], {cwd: root, stdio: ['pipe', log.fd, log.fd]});
  // The collector's existing hidden-stdin protocol; no secret arguments or logs.
  child.stdin.end(JSON.stringify({site_url: 'http://127.0.0.1:8787', local_preview: true, market_token: credentials.market_token}) + '\n');
  console.log('Local read-only ' + (mode === 'benchmarks' ? 'benchmark sync' : mode === 'watchlist' ? 'watchlist collector' : 'collector') + ' started; logs remain in private/access-runtime.');
  process.on('SIGINT', () => child.kill('SIGINT')); process.on('SIGTERM', () => child.kill('SIGTERM'));
  child.on('exit', async code => {await log.close(); process.exitCode = code || 0;});
  child.on('error', async () => {await log.close(); console.error('Unable to start the local collector'); process.exitCode = 1;});
}
