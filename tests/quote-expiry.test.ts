import test from 'node:test';
import assert from 'node:assert/strict';
import type {WatchQuote} from '../backend/src/watchlist/types';
import {quoteState} from '../frontend/src/modules/watchlist/quote-presentation';
import {createQuoteClock} from '../frontend/src/modules/watchlist/quote-clock';
import type {WatchList} from '../backend/src/watchlist/types';

test('an evaluated quote beyond its server expiry cannot keep a realtime label', () => {
  const quote = {last: '10', status: 'snapshot', quality: 'realtime', marketPhase: 'trading', latestAttempt: {status: 'ok'}, evaluatedAt: '2026-12-11T00:02:31Z', expiresAt: '2026-12-11T00:02:30Z'} as unknown as WatchQuote;
  assert.equal(quoteState(quote), '上次报价');
});

test('monotonic deadlines include slow requests, reject older receipts and expire list and detail from one value', () => {
  let now=100; const clock=createQuoteClock(()=>now);
  const quote={last:'10',sourceAt:'2026-12-11T00:00:00Z',status:'snapshot',quality:'realtime',marketPhase:'trading',latestAttempt:{status:'ok'},evaluatedAt:'2026-12-11T00:00:00Z',expiresAt:'2026-12-11T00:02:30Z'} as unknown as WatchQuote;
  const list=(q=quote)=>({revision:1,items:[{id:'HK:00700',quote:q}]} as WatchList);
  assert.equal(quoteState(clock.accept(list(),0)!.items[0].quote),'实时');
  now=149999; assert.equal(quoteState(clock.render()!.items[0].quote),'实时');
  now=150000; assert.equal(quoteState(clock.render()!.items[0].quote),'上次报价');
  assert.equal(quoteState(clock.accept(list(),now)!.items[0].quote),'上次报价'); // Same receipt cannot renew itself.
  const recovered={...quote,evaluatedAt:'2026-12-11T00:03:00Z',expiresAt:'2026-12-11T00:05:30Z'};
  assert.equal(quoteState(clock.accept(list(recovered),now)!.items[0].quote),'实时');
  assert.equal(clock.accept(list(),now)!.items[0].quote.evaluatedAt,recovered.evaluatedAt);
  assert.equal(quoteState(clock.expire()!.items[0].quote),'上次报价');
  const slow=createQuoteClock(()=>200000); assert.equal(quoteState(slow.accept(list(),0)!.items[0].quote),'上次报价');
});

test('an early timer render followed by a delayed effect still schedules the just-expired quote',()=>{
  let now=0;const clock=createQuoteClock(()=>now);
  const quote={last:'10',status:'snapshot',quality:'realtime',marketPhase:'trading',latestAttempt:{status:'ok'},evaluatedAt:'2026-12-11T00:00:00Z',expiresAt:'2026-12-11T00:00:01Z'} as unknown as WatchQuote;
  clock.accept({revision:1,items:[{id:'HK:00700',quote}]} as WatchList,0);
  now=999.9;assert.equal(quoteState(clock.render()!.items[0].quote),'实时');
  now=1000.1;assert.equal(clock.nextDelay(),0);
  assert.equal(quoteState(clock.render()!.items[0].quote),'上次报价');assert.equal(clock.nextDelay(),Infinity);
});

for (const legacy of [false, true]) test('license revocation clears cached amounts and fences late packets until reauthorization, legacy='+legacy, () => {
  let now=0;
  const clock=createQuoteClock(()=>now);
  const quote={last:'10',previous:'9',status:'snapshot',quality:'realtime',marketPhase:'trading',latestAttempt:{status:'ok'},
    evaluatedAt:'2026-12-11T00:00:00Z',expiresAt:'2026-12-11T00:02:30Z'} as unknown as WatchQuote;
  const list=(q:WatchQuote,revision=2)=>({revision,items:[{id:'SH:600519',quote:q}]} as WatchList);
  assert.equal(quoteState(clock.accept(list(quote),0)!.items[0].quote),'实时');
  now=80000;
  const denial:WatchQuote={...quote,last:null,previous:null,status:'unavailable',availabilityCode:'LICENSE_UNCONFIRMED',
    evaluatedAt:legacy?undefined:'2026-12-11T00:01:20Z',expiresAt:null};
  const revoked=clock.accept(list(denial,1),79000)!;
  assert.equal(revoked.revision,2);
  assert.equal(quoteState(revoked.items[0].quote),'行情使用许可待确认');
  assert.equal(revoked.items[0].quote.last,null);
  assert.equal(clock.accept(list({...quote,evaluatedAt:'2026-12-11T00:01:19Z'}),78000)!.items[0].quote.last,null);
  now=160000;
  assert.equal(clock.render()!.items[0].quote.previous,null);
  assert.equal(clock.nextDelay(),Infinity);
  const renewed={...quote,evaluatedAt:'2026-12-11T00:02:40Z',expiresAt:'2026-12-11T00:05:10Z'};
  assert.equal(quoteState(clock.accept(list(renewed),now)!.items[0].quote),'实时');
  if (!legacy) assert.equal(clock.accept(list(denial),79000)!.items[0].quote.last,'10');
});

test('a detail denial clears both licensed venues even when the following watchlist read fails', () => {
  const clock = createQuoteClock(()=>0);
  const quote = {last:'10',previous:'9',status:'snapshot',evaluatedAt:'2026-12-11T00:00:00Z',expiresAt:'2026-12-11T00:02:30Z'} as WatchQuote;
  const items = ['SH:600519','SZ:000001','HK:00700'].map(id=>({id,quote}));
  clock.accept({revision:3,items} as WatchList,0);
  const revoked = clock.revoke({...quote,availabilityCode:'LICENSE_UNCONFIRMED',status:'unavailable',evaluatedAt:'2026-12-11T00:01:20Z'})!;
  assert.deepEqual(revoked.items.map(i=>i.quote.last),[null,null,'10']);
  assert.deepEqual(clock.render()!.items.map(i=>i.quote.previous),[null,null,'9']);
});
