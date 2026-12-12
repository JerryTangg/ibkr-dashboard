import test from 'node:test';
import assert from 'node:assert/strict';
import {accessRequest, createAccessTransport, LockedError, verificationFailure, type UnlockState} from '../frontend/src/modules/access/transport';

const state = (): UnlockState => ({unlocked: true, csrf: 'synthetic-csrf', expiresAt: Date.now() + 900000, absoluteExpiresAt: Date.now() + 28800000, serverTime: Date.now()});
test('locked transport sends no business requests, and scopes business paths', async () => {
  let sent = 0; const client = createAccessTransport(async () => {sent++; return new Response('{}');});
  await assert.rejects(client.apiFetch('/api/v1/data'), LockedError); assert.equal(sent, 0);
  client.accept(state());
  await assert.rejects(client.apiFetch('/api/v1/market/service/manifest')); assert.equal(sent, 0);
  await assert.rejects(client.apiFetch('/api/v1/daily/service/run', {method: 'POST'})); assert.equal(sent, 0);
});
test('lock aborts pending requests and late parallel responses cannot refill a new session', async () => {
  const releases: ((response: Response) => void)[] = [], signals: AbortSignal[] = [];
  const client = createAccessTransport(async (_path, init) => {signals.push(init!.signal!); return new Promise(resolve => releases.push(resolve));});
  client.accept(state());
  const first = client.apiFetch('/api/v1/data'), second = client.apiFetch('/api/v1/status');
  const rejected = Promise.all([assert.rejects(first, LockedError), assert.rejects(second, LockedError)]);
  client.lock(); client.accept(state());
  assert.ok(signals.every(signal => signal.aborted));
  releases.forEach(release => release(new Response('{"sensitive":"synthetic"}')));
  await rejected;
});
test('an expired body is rejected even when headers arrived before expiration', async () => {
  let release!: () => void;
  const stream = new ReadableStream({start(controller) {release = () => {controller.enqueue(new TextEncoder().encode('{}')); controller.close();};}});
  const client = createAccessTransport(async () => new Response(stream)); client.accept(state());
  const request = client.apiFetch('/api/v1/data');
  const rejected = assert.rejects(request, LockedError);
  await Promise.resolve(); client.lock(); release(); await rejected;
});
test('401/423 closes all requests and mutations receive session CSRF', async () => {
  let closed = 0;
  const client = createAccessTransport(async (_path, init) => {
    assert.equal(new Headers(init!.headers).get('X-Fomo-CSRF'), 'synthetic-csrf');
    assert.equal(new Headers(init!.headers).get('X-Fomo-Request'), '1'); assert.equal(init!.redirect, 'error');
    return new Response('{}', {status: 423});
  });
  client.subscribe(() => closed++); client.accept(state());
  await assert.rejects(client.apiFetch('/api/v1/imports', {method: 'POST'}), LockedError); assert.equal(closed, 1); assert.equal(client.valid(), false);
});

for (const [status, reason] of [[401, 'signin'], [423, 'server']] as const) {
  test(`business ${status} closes the current session once as ${reason}`, async () => {
    const reasons:string[] = [];
    const client = createAccessTransport(async () => new Response(null, {status}));
    client.subscribe(value => reasons.push(value)); client.accept(state());
    await Promise.all(['/api/v1/data','/api/v1/status'].map(path => assert.rejects(client.apiFetch(path), LockedError)));
    assert.deepEqual(reasons,[reason]); assert.equal(client.valid(),false);
  });
  test(`late ${status} cannot revoke a replacement session`, async () => {
    const pending = Promise.withResolvers<Response>(), reasons:string[] = [];
    const client = createAccessTransport(() => pending.promise);
    client.subscribe(reason => reasons.push(reason)); client.accept(state());
    const oldRequest = assert.rejects(client.apiFetch('/api/v1/status'),LockedError);
    client.accept({...state(),csrf:'new-session'});
    pending.resolve(new Response(null,{status})); await oldRequest;
    assert.deepEqual(reasons,['local']); assert.equal(client.valid(),true);
  });
}

test('deadlines use the earlier server limit and include transit time, invalid metadata fails closed', () => {
  const client = createAccessTransport(), s = state(), reasons:string[] = [];
  client.subscribe(reason => reasons.push(reason));
  assert.ok(client.accept({...s,absoluteExpiresAt:s.serverTime+12000}, Date.now()-5000));
  assert.ok(client.remaining()>0 && client.remaining()<=7000);
  assert.equal(client.accept({...s,absoluteExpiresAt:s.serverTime+1000},Date.now()-1500),false);
  for (const fields of [{csrf:' '},{absoluteExpiresAt:Infinity},{serverTime:NaN}]) {
    assert.equal(client.accept({...s,...fields}),false); assert.equal(client.valid(),false);
  }
  assert.deepEqual(reasons,['expired','unavailable','unavailable','unavailable']);
});

test('verification failures distinguish platform login, access lock, offline and service outages', () => {
  assert.equal(verificationFailure({code:'UNAUTHENTICATED'},true),'signin');
  assert.equal(verificationFailure({code:'ACCESS_LOCKED'},true),'server');
  assert.equal(verificationFailure(new TypeError(),false),'offline');
  assert.equal(verificationFailure(new DOMException('','TimeoutError'),true),'timeout');
  for (const code of ['PASSWORD_INCORRECT','ANSWER_INCORRECT','SERVICE_UNAVAILABLE']) {
    assert.equal(verificationFailure({code},true),'unavailable');
  }
});

test('a verification timeout while buffering the response keeps its specific recovery state', async t => {
  const timeout = new DOMException('expired','TimeoutError');
  t.mock.method(globalThis,'fetch',async () => new Response(new ReadableStream({start(c){ c.error(timeout); }})));
  await assert.rejects(accessRequest('status'), (error:unknown) => error === timeout);
});

test('a canceled status check preserves the caller abort reason', async t => {
  const caller = new AbortController();
  t.mock.method(globalThis,'fetch',async (_path:unknown, options:RequestInit) => {
    caller.abort(); options.signal!.throwIfAborted();
  });
  await assert.rejects(accessRequest('status',undefined,undefined,caller.signal), (error:unknown) => error === caller.signal.reason);
});

test('non-JSON verification responses keep the platform, access and timeout actions separate', async t => {
  const replies = [[401,'signin'], [423,'server'], [408,'timeout'], [504,'timeout'], [503,'unavailable']] as const;
  let status = 0;
  t.mock.method(globalThis,'fetch',async () => new Response('<html>gateway</html>',{status}));
  for (const [code,reason] of replies) {
    status = code;
    await assert.rejects(accessRequest('status'), (error:unknown) => verificationFailure(error,true) === reason);
  }
});

test('wrong password or answer stays a form error and keeps the rate-limit information', async t => {
  t.mock.method(globalThis,'fetch',async (url:string) => Response.json({
    error: url.endsWith('/login') ? 'PASSWORD_INCORRECT' : 'ANSWER_INCORRECT',
    message:'请稍后重试',retryAfter:10,
  },{status:401}));
  for (const path of ['login','reset']) {
    await assert.rejects(accessRequest(path,{}),{code:path==='login'?'PASSWORD_INCORRECT':'ANSWER_INCORRECT', retryAfter:10});
  }
});
