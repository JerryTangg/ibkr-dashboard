import {test} from 'node:test';
import assert from 'node:assert/strict';
import {manifest,validateBatch,valueMarket,type QuoteBatch,type Quote,type MarketSnapshot} from '../backend/src/market';
import type {Position} from '../backend/src/accounting';
const id='11111111-1111-4111-8111-111111111111',now=Date.parse('2026-10-23T14:00:00Z');
const p=(override:Partial<Position>={}):Position=>({conid:'1',symbol:'TEST',underlyingSymbol:'TEST',description:'Test',assetCategory:'STK',currency:'USD',quantity:'0.1234',multiplier:'1',cost:'10',value:'12',unrealized:'2',baseValue:'12',...override});
const s=(ps:Position[]):MarketSnapshot=>({period:['20261001','20261023'],days:[{date:'20261023',positions:ps}],averageCosts:{asOf:'20261023',byConid:Object.fromEntries(ps.map(row=>[row.conid,{unitPrice:null,costBasis:row.cost,unrealized:row.unrealized,returnPercent:null,baseUnrealized:null,issue:null}])),totalUnrealizedBase:null,issue:null}});
const q=(override:Partial<Quote>={}):Quote=>({conid:'1',provider:'futu',sourceCode:'TEST',mode:'realtime',market:'open',last:{price:'100',at:new Date(now).toISOString(),timeBasis:'exchange'},bid:null,ask:null,error:null,...override});
const b=(qs:Quote[]):QuoteBatch=>({version:1,snapshotId:id,collectedAt:new Date(now).toISOString(),providers:{futu:{connected:true,message:'ok'},ibkr:{connected:true,message:'ok'}},quotes:qs});
test('market overlay preserves fractional decimal values and signed short-option costs',()=>{
 const ps=[p(),p({conid:'2',assetCategory:'OPT',currency:'HKD',quantity:'-1',multiplier:'200',cost:'-2000',value:'-1800'}),p({conid:'3',assetCategory:'OPT',quantity:'-2',multiplier:'100',cost:'-1500',value:'-1200'})];
 const snapshot=s(ps),before=JSON.stringify(snapshot);
 const quotes=[q(),q({conid:'2',last:{price:'7.5',at:new Date(now).toISOString(),timeBasis:'exchange'}}),q({conid:'3',provider:'ibkr',last:{price:'8',at:new Date(now).toISOString(),timeBasis:'received'}})];
 const view=valueMarket(id,snapshot,b(quotes),now);
 assert.deepEqual(view.positions.map(x=>x.unrealized),['2.34','500',null]);
 assert.deepEqual(view.positions.map(x=>x.changeFromReport),['0.34','300',null]);
 assert.equal(view.positions[2].price,null);
 assert.equal(view.providers.ibkr.connected,false);
 assert.equal(JSON.stringify(snapshot),before);
 assert.deepEqual(manifest(id,snapshot).instruments.map(x=>x.conid),['1','2']);
});
test('live P&L uses the same average cost as the holdings page, never report FIFO',()=>{
 const snapshot=s([p()]);snapshot.averageCosts.byConid['1'].costBasis='11';snapshot.averageCosts.byConid['1'].unrealized='1';
 const view=valueMarket(id,snapshot,b([q()]),now);
 assert.equal(view.positions[0].unrealized,'1.34');
 assert.equal(view.positions[0].reportUnrealized,'1');
 assert.equal(view.positions[0].changeFromReport,'0.34');
 snapshot.averageCosts.byConid['1'].costBasis=null;
 const unavailable=valueMarket(id,snapshot,b([q()]),now);
 assert.equal(unavailable.positions[0].unrealized,null);
 assert.equal(unavailable.summary[0].unrealized,null);
});
test('only Futu instruments enter collection; report-only portfolios accept an empty batch',()=>{
 const ps=[p(),p({conid:'2',currency:'HKD'}),p({conid:'3',currency:'HKD',assetCategory:'OPT'}),p({conid:'4',assetCategory:'OPT'}),p({conid:'5',currency:'EUR'})];
 assert.deepEqual(manifest(id,s(ps)).instruments.map(x=>[x.provider,x.conid]),[['futu','1'],['futu','2'],['futu','3']]);
 const qs=[q(),q({conid:'2'}),q({conid:'3'})];
 assert.equal(validateBatch(b(qs),id,ps,now).providers.ibkr.connected,false);
 for (const provider of ['ibkr','futu'] as const) assert.throws(()=>validateBatch(b([...qs,q({conid:'4',provider})]),id,ps,now));
 assert.deepEqual(manifest(id,s(ps.slice(3))).instruments,[]);
 assert.doesNotThrow(()=>validateBatch(b([]),id,ps.slice(3),now));
 assert.throws(()=>validateBatch(b(qs.slice(0,2)),id,ps,now));
});
test('zero, crossed, stale or incomplete books fall back to recent last trade',()=>{
 const at=new Date(now).toISOString(),pt=(price:string)=>({price,at,timeBasis:'exchange' as const});
 for(const book of [{bid:pt('0'),ask:pt('101')},{bid:pt('102'),ask:pt('101')},{bid:pt('98'),ask:null},{bid:{...pt('98'),at:new Date(now-600000).toISOString()},ask:pt('102')}]){
  const v=valueMarket(id,s([p()]),b([q(book)]),now).positions[0];assert.equal(v.price,'100');assert.equal(v.method,'last');
 }
 const v=valueMarket(id,s([p()]),b([q({bid:pt('99'),ask:pt('102')})]),now).positions[0];assert.equal(v.price,'100.5');assert.equal(v.method,'midpoint');
});
test('closed cached books do not override exchange-stamped last; legacy Gateway quotes stay disabled',()=>{
 const at=new Date(now).toISOString(),book={bid:{price:'2',at,timeBasis:'received' as const},ask:{price:'4',at,timeBasis:'received' as const}};
 const closed=valueMarket(id,s([p()]),b([q({...book,market:'closed'})]),now).positions[0];assert.equal(closed.price,'100');assert.equal(closed.status,'closed');
 for(const position of [p(),p({assetCategory:'OPT'})]) {
   const row=valueMarket(id,s([position]),b([q({...book,provider:'ibkr',market:'closed',mode:'delayed_frozen'})]),now).positions[0];
   assert.deepEqual([row.price,row.bid,row.ask,row.unrealized],[null,null,null,null]);
 }
});
test('missing prices never produce a zero-valued full portfolio total',()=>{
 const view=valueMarket(id,s([p(),p({conid:'2'})]),b([q(),q({conid:'2',last:null,error:'no entitlement'})]),now);
 assert.equal(view.positions[1].unrealized,null);assert.equal(view.summary[0].unrealized,null);assert.equal(view.summary[0].partialUnrealized,'2.34');assert.equal(view.summary[0].covered,1);
});
test('staleness, disconnect and unconfirmed modes suppress P&L; delayed stays labelled',()=>{
 const ps=s([p()]);
 assert.equal(valueMarket(id,ps,b([q()]),now+46000).positions[0].status,'disconnected');
 const stale=b([q()]);stale.collectedAt=new Date(now+360000).toISOString();
 assert.equal(valueMarket(id,ps,stale,now+360000).positions[0].unrealized,null);
 const offline=b([q()]);offline.providers.futu.connected=false;
 assert.equal(valueMarket(id,ps,offline,now).positions[0].unrealized,null);
 assert.equal(valueMarket(id,ps,b([q({mode:'unknown',market:'closed'})]),now).positions[0].unrealized,null);
 assert.equal(valueMarket(id,ps,b([q({mode:'delayed'})]),now).positions[0].status,'delayed');
 assert.equal(valueMarket('22222222-2222-4222-8222-222222222222',ps,b([q()]),now).positions[0].unrealized,null);
});
test('full-batch validation rejects wrong routing, duplicates, missing and future data',()=>{
 const ps=[p()];
 for(const batch of [b([]),b([q(),q()]),b([q({provider:'ibkr'})]),{...b([q()]),snapshotId:'22222222-2222-4222-8222-222222222222'},b([q({last:{price:'NaN',at:new Date(now).toISOString(),timeBasis:'received'}})]),b([q({last:{price:'1',at:new Date(now+60000).toISOString(),timeBasis:'received'}})])])assert.throws(()=>validateBatch(batch,id,ps,now));
 const batch=b([q()]);batch.collectedAt='2026-10-23T22:00:00+08:00';assert.equal(validateBatch(batch,id,ps,now).collectedAt,'2026-10-23T14:00:00.000Z');
});
test('wide two-sided quotes carry an explicit valuation caution',()=>{
 const at=new Date(now).toISOString();const view=valueMarket(id,s([p()]),b([q({bid:{price:'1',at,timeBasis:'received'},ask:{price:'3',at,timeBasis:'received'}})]),now);
 assert.equal(view.positions[0].price,'2');assert.match(view.positions[0].message!,/价差超过 20%/);
});
