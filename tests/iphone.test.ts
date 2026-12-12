import {test} from 'node:test';
import assert from 'node:assert/strict';
import {phoneBridge, phoneRoute, phoneSelection} from '../frontend/src/modules/iphone/navigation';
import {chartRows} from '../frontend/src/modules/iphone/series';

test('iPhone presentation requires both the negotiated bridge and an exact version tag',()=>{
  const bridge={postMessage(){}};
  const webkit={messageHandlers:{fomoNavigation:bridge}};
  const navigator={userAgent:'AppleWebKit/605.1.15 FomoIOS/1'} as Navigator;
  assert.equal(phoneBridge({navigator,webkit}),bridge);
  assert.equal(phoneBridge({navigator}),undefined);
  for (const userAgent of ['Safari','Web FomoIOS/10','Web FomoIOS/1.1','OtherFomoIOS/1']) {
    assert.equal(phoneBridge({navigator:{userAgent} as Navigator,webkit}),undefined);
  }
});

test('native tab requests only select five first-party client routes',()=>{
  assert.deepEqual(['overview','positions','watchlist','options','more'].map(phoneRoute),
    ['/','/positions','/watchlist','/options','/more']);
  for (const input of ['hidden','constructor','__proto__','toString','/api/v1/seed','https://example.test','/data','reports',
    'overview?auth=123',1,null,[],{tab:'positions'}]) assert.equal(phoneRoute(input),null);
});

test('secondary screens retain their tab, including cash origin',()=>{
  assert.equal(phoneSelection('reports','positions'),'more');
  assert.equal(phoneSelection('data','positions'),'more');
  assert.equal(phoneSelection('cash-transactions','positions'),'positions');
  assert.equal(phoneSelection('cash-transactions','overview'),'overview');
  assert.equal(phoneSelection('cash-transactions','more'),'more');
  assert.equal(phoneSelection('watchlist','positions'),'watchlist');
});

const curve = {snapshotId:'current',period:'1m',method:'twr',currency:'USD',
  navPoints:[{date:'20261030',nav:'100.000000001'},{date:'20261102',nav:'102.218'}]} as const;
const payload = {...curve,navPoints:[...curve.navPoints]};
test('NAV chart retains original decimal strings and calendar spacing without manufacturing weekend points',()=>{
  const result=chartRows(payload,'current','1m');
  assert.equal(result.length,2);
  assert.equal(result[1].at-result[0].at,3*86400000);
  assert.deepEqual(result.map(p=>p.nav),curve.navPoints.map(p=>p.nav));
});

test('wrong series and incomplete NAV data never display as current or zero',()=>{
  assert.throws(()=>chartRows(payload,'earlier','1m'));
  assert.throws(()=>chartRows(payload,'current','all'));
  assert.throws(()=>chartRows({...payload,method:'mwr'},'current','1m'));
  for (const navPoints of [[],curve.navPoints.slice().reverse(),[curve.navPoints[0],curve.navPoints[0]],
    [{date:'20260230',nav:'91'}],...['','NaN','Infinity',' ',null].map(nav=>[{date:'20261001',nav:nav as string}])]) {
    assert.throws(()=>chartRows({...payload,navPoints},'current','1m'));
  }
});
