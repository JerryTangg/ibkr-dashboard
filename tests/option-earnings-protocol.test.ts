import test from 'node:test';
import assert from 'node:assert/strict';
import type {OptionEarningsResponse} from '../backend/src/option-earnings/types';
import {createEarningsFixture, syntheticAnnouncement, syntheticNoticeUrl} from './fixtures/option-earnings';

test('private holdings-only earnings API caches, revises, cancels, and isolates source failures without changing the ledger', {timeout: 40000}, async () => {
  let mode = 'confirmed', calls = 0;
  const fixture = await createEarningsFixture({outbound: request => {
    calls++;
    if (mode === 'error') return new Response('Synthetic unavailable', {status: 503});
    if (request.url === 'https://www.microsoft.com/en-us/investor/default') return new Response(mode === 'pending' ?
      '<h1>Microsoft Investor Relations</h1>The next earnings release will be announced soon.' :
      `<h1>Microsoft Investor Relations</h1><a href="${syntheticNoticeUrl}">Quarterly earnings release date</a>`);
    if (request.url === syntheticNoticeUrl) return new Response(mode === 'cancelled' ?
      syntheticAnnouncement().replace(/<p>[\s\S]*$/, '<p>Microsoft has cancelled the financial results release.</p>') :
      syntheticAnnouncement(mode === 'rescheduled' ? 'January 20, 2027' : mode === 'same-day' ? 'January 15, 2027' : 'January 13, 2027'));
    throw Error('Unexpected synthetic source ' + request.url);
  }});
  const {mf, db, bucket, get} = fixture;
  const path = 'options/earnings?snapshot=earnings&conids=101,102';
  const read = async (refresh = false) => {
    const response = await get(path + (refresh ? '&refresh=1' : '')); assert.equal(response.status, 200);
    return await response.json() as OptionEarningsResponse;
  };
  const expire = async () => {
    const old = JSON.parse((await db.prepare("SELECT value FROM app_state WHERE key='option-earnings:v1:MSFT'").first<{value: string}>())!.value);
    await db.prepare("UPDATE app_state SET value=? WHERE key='option-earnings:v1:MSFT'").bind(JSON.stringify({...old, attemptedAt: '2000-01-01T00:00:00Z'})).run();
  };
  try {
    assert.equal((await get(path, {cookie: ''})).status, 423);
    assert.equal((await get(path, {'x-fomo-service-token': 'synthetic'})).status, 403);
    for (const bad of ['options/earnings?conids=101', 'options/earnings?snapshot=earnings&conids=101,101',
      'options/earnings?snapshot=earnings&conids=999', 'options/earnings?snapshot=earnings&conids=101&url=https://example.test',
      'options/earnings?snapshot=earnings&conids=101,102,103,104,105,106,107']) assert.equal((await get(bad)).status, 400);
    assert.equal((await get('options/earnings?snapshot=old&conids=101')).status, 409);
    assert.equal(calls, 0);
    const ledgerBefore = await (await bucket.get('earnings.json'))!.text();
    const first = await read(); assert.deepEqual(first.items.map(i => i.status), ['outside_expiry', 'before_expiry']);
    assert.equal(first.items[1].schedule.event?.source.url, syntheticNoticeUrl);
    assert.equal(first.items[1].schedule.event?.timeZone, 'America/New_York');
    const callCount = calls; await read(); assert.equal(calls, callCount, 'same issuer is queried once and cached');
    for (const [next, expected] of [['rescheduled', 'outside_expiry'], ['same-day', 'uncertain'], ['pending', 'pending'], ['confirmed', 'before_expiry'], ['cancelled', 'cancelled'], ['confirmed', 'before_expiry'], ['error', 'unavailable']] as const) {
      mode = next; await expire(); const result = await read(true);
      assert.equal(result.items[1].status, expected, next);
      if (next === 'error') {assert.equal(result.items[1].schedule.event, null); assert.equal(result.items[1].schedule.lastKnown?.date, '2027-01-13');}
    }
    const afterCalls = calls; await read(); assert.equal(calls, afterCalls, 'failures have a bounded retry cache');
    assert.ok((await db.prepare("SELECT COUNT(*) AS n FROM app_state WHERE key LIKE 'option-earnings:v1:MSFT:revision:%'").first<{n: number}>())!.n >= 3);
    assert.equal(await (await bucket.get('earnings.json'))!.text(), ledgerBefore);
    assert.equal(await db.prepare("SELECT value FROM app_state WHERE key='active_snapshot'").first<string>('value'), 'earnings');
  } finally {await mf.dispose();}
});
