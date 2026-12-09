import test from 'node:test';
import assert from 'node:assert/strict';
import {searchInstruments,findInstrument} from '../backend/src/watchlist/catalog';
import {mergeOrder, sorted} from '../frontend/src/modules/watchlist/model';
import type {WatchItem} from '../backend/src/watchlist/types';

test('public stock directory resolves listings, cross-listings, currency counters and class shares',()=>{
  for (const [input,id] of Object.entries({'700':'HK:00700','00700.HK':'HK:00700','HK.00700':'HK:00700','腾讯控股':'HK:00700',
    'US.aapl':'NASDAQ:AAPL','Apple Inc':'NASDAQ:AAPL','英伟达':'NASDAQ:NVDA','brk-b':'NYSE:BRK.B','台积电':'NYSE:TSM',
    'US.V':'NYSE:V','ASML.US':'NASDAQ:ASML','600519.SS':'SH:600519','000001.SZ':'SZ:000001','920002.BJ':'BJ:920002'})) {
    assert.equal(searchInstruments(input)[0]?.id,id,input);
  }
  const byd=searchInstruments('比亚迪');
  for(const id of ['HK:01211','HK:81211','SZ:002594']) assert.ok(byd.some(i=>i.id===id),id);
  assert.equal(findInstrument('HK:81211')?.currency,'CNY');
  assert.equal(searchInstruments('SPY.US').some(s=>s.code==='SPY'),false);
  assert.deepEqual(searchInstruments('NOT A REAL SECURITY ZZ'),[]);
});
test('editing one market affects only retained market slots and sorting keeps missing values last',()=>{
  const rows=['HK:00700','NASDAQ:AAPL','HK:01211','SH:600519','HK:00005'].map((id,n)=>({...findInstrument(id)!,
    quote:{percent:[null,'0','0','-2','1'][n]}} as WatchItem));
  assert.deepEqual(mergeOrder(rows,'HK',['HK:00005','HK:01211']),['NASDAQ:AAPL','HK:00005','SH:600519','HK:01211']);
  assert.deepEqual(sorted(rows,-1).map(r=>r.code),['00005','AAPL','01211','600519','00700']);
  assert.deepEqual(sorted(rows,1).map(r=>r.code),['600519','AAPL','01211','00005','00700']);
});
