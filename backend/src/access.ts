import {digest, equal, hashSecret, randomSecret, verifySecret} from './access-crypto';
import {json, sameOrigin} from './security';
import {provisionHostedAccess} from './access-provision';

export const IDLE_MS = 15 * 60 * 1000, ABSOLUTE_MS = 8 * 60 * 60 * 1000;
type Config = {owner_id: string; password_hash: string; answer_hash: string; question: string; version: string};
export type AccessSession = {token_hash: string; actor: string; version: string; created_at: number; last_active_at: number; csrf: string};
export class AccessError extends Error {
  constructor(public code: string, public status: number, message: string, public retry = 0) {super(message);}
}
function database(env: Cloudflare.Env) {if (!env.DB) throw Error('ACCESS_STORAGE_UNAVAILABLE'); return env.DB;}
function config(env: Cloudflare.Env) {return database(env).prepare('SELECT * FROM access_config WHERE id=1').first<Config>();}
function local(request: Request, env: Cloudflare.Env) {
  return env.LOCAL_DEVELOPMENT === '1' && ['127.0.0.1', 'localhost'].includes(new URL(request.url).hostname);
}
function cookieName(request: Request, env: Cloudflare.Env) {return local(request, env) ? 'fomo_access_local' : '__Host-fomo_access';}
function cookie(request: Request, env: Cloudflare.Env, token = '') {
  return `${cookieName(request, env)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? ABSOLUTE_MS / 1000 : 0}${local(request, env) ? '' : '; Secure'}`;
}
function sessionToken(request: Request, env: Cloudflare.Env) {
  const matches = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).filter(s => s.startsWith(cookieName(request, env) + '='));
  const value = matches.length === 1 ? matches[0].slice(matches[0].indexOf('=') + 1) : '';
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}
function locked(): never {throw new AccessError('ACCESS_LOCKED', 423, '请输入访问密码');}
function origin(request: Request, env: Cloudflare.Env) {
  if (!sameOrigin(request, local(request, env) ? env.APP_ORIGIN : undefined) || request.headers.get('x-fomo-request') !== '1') throw new AccessError('ORIGIN_REJECTED', 403, '请在本站重新操作');
}
function validSecret(value: unknown): value is string {return typeof value === 'string' && [...value].length >= 8 && value.length <= 256;}
async function body(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new AccessError('INVALID_INPUT', 400, '请检查输入内容');
  const reader = request.body?.getReader(); if (!reader) throw new AccessError('INVALID_INPUT', 400, '请检查输入内容');
  let text = '', size = 0; const decoder = new TextDecoder();
  while (true) {const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > 4096) {await reader.cancel(); throw new AccessError('INVALID_INPUT', 400, '输入内容过长');} text += decoder.decode(chunk.value, {stream: true});}
  const parsed: unknown = JSON.parse(text + decoder.decode());
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new AccessError('INVALID_INPUT', 400, '请检查输入内容');
  return parsed as Record<string, unknown>;
}
async function limit(request: Request, env: Cloudflare.Env, actor: string, scope: string) {
  const now = Date.now(), window = scope === 'login' ? 900000 : 3600000, max = scope === 'login' ? 10 : 5;
  const bucket = Math.floor(now / window), source = request.headers.get('cf-connecting-ip') || 'unknown';
  const keys = await Promise.all([`actor:${actor}`, `source:${source}`, 'global'].map(v => digest(`${scope}:${v}`)));
  // Reserve before slow hashing. Atomic upserts survive worker restarts and races.
  const counts = await database(env).batch<{attempts: number}>(keys.map(key => database(env).prepare('INSERT INTO access_attempts(key,bucket,attempts) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN bucket=excluded.bucket THEN attempts+1 ELSE 1 END,bucket=excluded.bucket RETURNING attempts').bind(key, bucket)));
  if (counts.some((result, index) => result.results[0].attempts > (index === 2 ? max * 3 : max))) throw new AccessError('ACCESS_RATE_LIMITED', 429, '尝试次数较多，请稍后再试', Math.ceil(((bucket + 1) * window - now) / 1000));
}
export async function requireAccess(request: Request, env: Cloudflare.Env, actor: string): Promise<AccessSession> {
  if (request.headers.get('sec-fetch-site') === 'cross-site') locked();
  const token = sessionToken(request, env); if (!token) locked();
  const row = await database(env).prepare('SELECT s.* FROM access_sessions s JOIN access_config c ON c.id=1 AND c.version=s.version AND c.owner_id=s.actor WHERE s.token_hash=? AND s.actor=? AND s.created_at>? AND s.last_active_at>?').bind(await digest(token), actor, Date.now() - ABSOLUTE_MS, Date.now() - IDLE_MS).first<Omit<AccessSession, 'csrf'>>();
  if (!row) locked();
  return {...row, csrf: await digest('csrf:' + token)};
}
export function requireCsrf(request: Request, session: AccessSession, env: Cloudflare.Env) {
  origin(request, env);
  if (!equal(request.headers.get('x-fomo-csrf') || '', session.csrf)) throw new AccessError('CSRF_REJECTED', 403, '页面已更新，请刷新后重试');
}
export function sessionState(session: AccessSession) {
  return {unlocked: true, csrf: session.csrf, expiresAt: Math.min(session.last_active_at + IDLE_MS, session.created_at + ABSOLUTE_MS), absoluteExpiresAt: session.created_at + ABSOLUTE_MS, serverTime: Date.now()};
}
async function issue(request: Request, env: Cloudflare.Env, actor: string, version: string) {
  const token = randomSecret(), now = Date.now(), db = database(env);
  await db.batch([
    db.prepare('DELETE FROM access_sessions WHERE created_at<=? OR last_active_at<=?').bind(now - ABSOLUTE_MS, now - IDLE_MS),
    db.prepare('INSERT INTO access_sessions(token_hash,actor,version,created_at,last_active_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM access_config WHERE id=1 AND owner_id=? AND version=?)').bind(await digest(token), actor, version, now, now, actor, version),
  ]);
  const headers = new Headers(request.headers); headers.set('cookie', cookieName(request, env) + '=' + token);
  return json(sessionState(await requireAccess(new Request(request.url, {headers}), env, actor)), 200, {'Set-Cookie': cookie(request, env, token)});
}
async function setupAllowed(request: Request, env: Cloudflare.Env) {
  if (!local(request, env) || env.ACCESS_LOCAL_SETUP !== '1') return false;
  return !await database(env).prepare('SELECT id FROM access_bootstrap WHERE id=1').first();
}
export async function handleAccess(request: Request, env: Cloudflare.Env, actor: string, path: string) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') throw new AccessError('ORIGIN_REJECTED', 403, '请在本站重新操作');
  if (path === 'access/status' && request.method === 'GET') {
    await provisionHostedAccess(request, env, actor);
    const current = await config(env);
    if (!current) return json({unlocked: false, initialized: false, setupAllowed: await setupAllowed(request, env)});
    if (current.owner_id !== actor) locked();
    try {return json({...sessionState(await requireAccess(request, env, actor)), initialized: true});}
    // Do not clear the cookie from a status response: a delayed response from
    // another tab must not erase a more recently issued login/reset cookie.
    catch (e) {if (!(e instanceof AccessError)) throw e; return json({unlocked: false, initialized: true});}
  }
  if (path === 'access/recovery' && request.method === 'GET') {
    const current = await config(env); if (!current || current.owner_id !== actor) locked();
    return json({question: current.question});
  }
  if (request.method !== 'POST' || !['access/setup', 'access/login', 'access/reset', 'access/activity', 'access/revoke'].includes(path)) return json({error: 'NOT_FOUND'}, 404);
  origin(request, env);
  if (path === 'access/activity' || path === 'access/revoke') {
    const session = await requireAccess(request, env, actor); requireCsrf(request, session, env);
    if (path === 'access/revoke') {
      await database(env).prepare('DELETE FROM access_sessions WHERE token_hash=?').bind(session.token_hash).run();
      return json({unlocked: false}, 200, {'Set-Cookie': cookie(request, env)});
    }
    const now = Date.now();
    // Expired sessions can never be resurrected by a late activity request.
    await database(env).prepare('UPDATE access_sessions SET last_active_at=MAX(last_active_at,?) WHERE token_hash=? AND last_active_at>? AND created_at>?').bind(now, session.token_hash, now - IDLE_MS, now - ABSOLUTE_MS).run();
    return json(sessionState(await requireAccess(request, env, actor)));
  }
  await limit(request, env, actor, path.split('/')[1] === 'reset' ? 'recovery' : path.split('/')[1]);
  const input = await body(request), current = await config(env);
  if (path === 'access/setup') {
    if (current || !await setupAllowed(request, env)) throw new AccessError('SETUP_CLOSED', 403, '首次设置需在本机私有页面完成');
    if (!validSecret(input.password) || !validSecret(input.answer) || typeof input.question !== 'string' || !input.question.trim() || input.question.length > 200) throw new AccessError('INVALID_INPUT', 400, '密码和答案均至少 8 个字符，请填写找回问题');
    if (input.password !== input.confirmation) throw new AccessError('PASSWORD_MISMATCH', 400, '两次输入的密码不一致');
    const password = await hashSecret(input.password), answer = await hashSecret(input.answer), version = randomSecret(), claim = randomSecret(), db = database(env);
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO access_bootstrap(id,claim) VALUES(1,?)').bind(claim),
      db.prepare('INSERT OR IGNORE INTO access_config(id,owner_id,password_hash,answer_hash,question,version) SELECT 1,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM access_bootstrap WHERE id=1 AND claim=?)').bind(actor, password, answer, input.question.trim(), version, claim),
    ]);
    if ((await config(env))?.version !== version) throw new AccessError('SETUP_CLOSED', 409, '访问密码已设置，请返回验证');
    return issue(request, env, actor, version);
  }
  if (!current || current.owner_id !== actor) locked();
  if (path === 'access/login') {
    if (typeof input.password !== 'string' || input.password.length > 256 || !await verifySecret(input.password, current.password_hash)) throw new AccessError('PASSWORD_INCORRECT', 401, '访问密码不正确，请重试');
    return issue(request, env, actor, current.version);
  }
  if (typeof input.answer !== 'string' || input.answer.length > 256 || !await verifySecret(input.answer, current.answer_hash)) throw new AccessError('ANSWER_INCORRECT', 401, '答案不正确，请重试');
  if (!validSecret(input.password)) throw new AccessError('INVALID_INPUT', 400, '新密码至少 8 个字符');
  if (input.password !== input.confirmation) throw new AccessError('PASSWORD_MISMATCH', 400, '两次输入的密码不一致');
  const version = randomSecret(), password = await hashSecret(input.password), db = database(env);
  const changed = await db.batch([
    db.prepare('UPDATE access_config SET password_hash=?,version=? WHERE id=1 AND version=? RETURNING version').bind(password, version, current.version),
    db.prepare('DELETE FROM access_sessions WHERE version<> (SELECT version FROM access_config WHERE id=1)'),
  ]);
  if (!changed[0].results.length) throw new AccessError('ACCESS_CHANGED', 409, '访问密码已更新，请重新验证');
  return issue(request, env, actor, version);
}
export function accessFailure(error: AccessError) {
  return json({error: error.code, message: error.message, retryAfter: error.retry || undefined}, error.status, error.retry ? {'Retry-After': String(error.retry)} : {});
}
