import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccessTransport, LockedError, type UnlockState} from '../frontend/src/modules/access/transport';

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
