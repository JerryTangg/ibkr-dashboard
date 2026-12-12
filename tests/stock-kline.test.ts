import test from 'node:test';
import assert from 'node:assert/strict';
import {validateBar,validateIdentity,validateQuote,derivedStatus,mergeBars} from '../backend/src/stock-kline/domain';
import {movingAverage} from '../frontend/src/modules/stock-kline/model';
import {syntheticBar,syntheticIdentity} from './fixtures/stock-kline';

test('stock candles retain Decimal precision, actual zero shares, quote previous-session basis and replacement volumes',()=>{
  const b=syntheticBar();assert.equal(validateBar({...b,volumeShares:'0'},'5m',syntheticIdentity).volumeShares,'0');
  for(const patch of [{volumeShares:undefined},{volumeShares:'NaN'},{volumeShares:'0.5'},{open:'402.5'},{periodEnd:b.periodStart},{periodStart:'2026-12-11T05:00:00Z',barKey:'2026-12-11T05:00:00Z'},{state:'final'}])assert.throws(()=>validateBar({...b,...patch},'5m',syntheticIdentity));
  const q={last:'402',previousSessionClose:'398',currency:'HKD',quoteAt:'2026-12-11T06:37:08Z',receivedAt:new Date().toISOString(),timeBasis:'source'};
  const quote=validateQuote(q,syntheticIdentity)!;assert.equal(quote.change,'4');assert.equal(Number(quote.changePct).toFixed(2),'1.01');
  assert.equal(validateQuote({...q,previousSessionClose:null},syntheticIdentity)!.change,null);assert.equal(validateQuote({...q,previousSessionClose:'0'},syntheticIdentity)!.changePct,null);
  assert.equal(mergeBars([b],[{...b,volumeShares:'125000'}])[0].volumeShares,'125000');
});
test('stock identity preserves class punctuation and requires metadata, session, currency and adjustment evidence',()=>{
  assert.equal(validateIdentity(syntheticIdentity,'HK:00700').providerCode,'HK.00700');
  for(const patch of [{securityType:'ETF'},{currency:'CNY'},{exchange:'NASDAQ'},{providerSecurityId:''},{session:'ALL'},{adjustment:'none'}])assert.throws(()=>validateIdentity({...syntheticIdentity,...patch},'HK:00700'));
  assert.equal(validateIdentity({...syntheticIdentity,providerCode:'US.BRK.B',providerSecurityId:'1234',exchange:'NYSE',currency:'USD',timeZone:'America/New_York'},'NYSE:BRK.B').providerCode,'US.BRK.B');
});
test('MA5/10/20 use exact closes, warm up and stop across unconfirmed gaps',()=>{
  const bars=Array.from({length:25},(_,i)=>syntheticBar(new Date(Date.parse('2026-12-11T05:00:00Z')+i*300000).toISOString(),{close:String(i+1)}));
  assert.equal(movingAverage(bars,5,[])[3].value,null);assert.equal(movingAverage(bars,5,[])[4].value,'3');
  assert.equal(movingAverage(bars,10,[])[9].value,'5.5');assert.equal(movingAverage(bars,20,[])[19].value,'10.5');
  const gap={from:bars[10].periodStart,to:bars[12].periodStart,kind:'disconnect' as const,reason:'synthetic disconnect'};
  const ma=movingAverage(bars,5,[gap]);assert.equal(ma[12].value,null);assert.equal(ma[16].value,'15');
});
