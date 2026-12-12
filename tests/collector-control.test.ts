import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createKlineFixture} from './fixtures/stock-kline';
import type {CollectorAuthority,CollectorState} from '../backend/src/collector-control/store';
import type {Work} from '../backend/src/stock-kline/types';

const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const tokens={mac:'1'.repeat(64),linux:'2'.repeat(64)};
async function fixture(){
  const f=await createKlineFixture({bindings:{COLLECTOR_HOST_CREDENTIALS:JSON.stringify({mac:hash(tokens.mac),linux:hash(tokens.linux)})}});
  const machine=(host:keyof typeof tokens,authority?:CollectorAuthority)=>({...f.service,'X-Fomo-Collector-Host':host,'X-Fomo-Collector-Token':tokens[host],...(authority?{'X-Fomo-Collector-Authority':JSON.stringify(authority)}:{})});
  const takeover=(host:string,generation:number)=>f.json<{state:CollectorState}>('collector/takeover','POST',{hostId:host,expectedGeneration:generation});
  const claim=(host:keyof typeof tokens,collectorId='synthetic-collector')=>f.json<{authority:CollectorAuthority;leaseUntil:number}>('market/service/collector/work','POST',{collectorId},machine(host));
  const expire=async()=>{await f.db.prepare("UPDATE app_state SET value=json_set(value,'$.leaseUntil',0,'$.notBefore',0) WHERE key='collector:authority'").run();await f.db.prepare('UPDATE stock_kline_series SET lease_until=0').run();};
  return {...f,machine,takeover,claimHost:claim,expire};
}

test('host-bound authority denies standby, forged host, browser, legacy writes and another live process',{timeout:40000},async()=>{
  const f=await fixture();try{
    assert.equal((await f.call('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector'},f.service)).status,403);
    assert.equal((await f.call('collector/takeover','POST',{hostId:'mac',expectedGeneration:0},{...f.headers,'X-Fomo-CSRF':''})).status,403);
    assert.equal((await f.call('collector/takeover','POST',{hostId:'unknown',expectedGeneration:0})).status,422);
    await f.takeover('mac',0);
    assert.equal((await f.call('market/service/collector/work','POST',{collectorId:'synthetic-collector'},f.machine('linux'))).status,409);
    assert.equal((await f.call('market/service/collector/work','POST',{collectorId:'synthetic-collector'},{...f.machine('mac'),'X-Fomo-Collector-Host':'linux'})).status,403);
    const first=await f.claimHost('mac');
    assert.equal((await f.call('market/service/collector/work','POST',{collectorId:'another-process'},f.machine('mac'))).status,409);
    assert.equal((await f.call('market/service/watchlist','GET',undefined,{...f.machine('mac',first.authority),origin:f.origin})).status,403);
    assert.equal((await f.call('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector'},f.machine('mac'))).status,422);
    assert.equal((await f.call('market/service/stock-kline/work','POST',{collectorId:'another-process',authority:first.authority},f.machine('mac'))).status,403);
    assert.equal((await f.call('market/service/watchlist','GET',undefined,f.machine('mac',{...first.authority,targetOrigin:'https://other.test'}))).status,403);
    const renewed=await f.claimHost('mac');assert.equal(renewed.authority.leaseId,first.authority.leaseId);
    await f.expire();const restarted=await f.claimHost('mac');assert.notEqual(restarted.authority.leaseId,first.authority.leaseId);
    assert.equal((await f.call('market/service/watchlist','GET',undefined,f.machine('mac',first.authority))).status,409);
    assert.equal((await f.call('market/service/watchlist','GET',undefined,f.machine('mac',restarted.authority))).status,200);
  }finally{await f.mf.dispose();}
});

test('takeover and rollback fence old writers while keeping committed receipts, source history and recovery',{timeout:40000},async()=>{
  const f=await fixture();try{
    await f.takeover('mac',0);const a=await f.claimHost('mac');await f.open();
    const w=(await f.json<{work:Work[]}>('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector',authority:a.authority},f.machine('mac'))).work[0];
    const batch={...f.batch(w),authority:a.authority};
    assert.equal((await f.call('market/service/stock-kline/ingest','POST',batch,f.machine('mac'))).status,200);
    const next=await f.takeover('linux',1);assert.equal(next.state.generation,2);assert.ok(next.state.notBefore>=a.leaseUntil);
    assert.equal((await f.call('market/service/collector/work','POST',{collectorId:'synthetic-collector'},f.machine('linux'))).status,409);
    assert.equal((await f.call('market/service/stock-kline/ingest','POST',{...batch,batch:2},f.machine('mac'))).status,409);
    const replay=await f.json<{duplicate:boolean}>('market/service/stock-kline/ingest','POST',batch,f.machine('mac'));assert.equal(replay.duplicate,true);
    await f.expire();const b=await f.claimHost('linux');
    const w2=(await f.json<{work:Work[]}>('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector',authority:b.authority},f.machine('linux'))).work[0];assert.notEqual(w2.epoch,w.epoch);
    assert.equal((await f.call('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector',authority:a.authority},f.machine('mac'))).status,409);
    assert.equal((await f.call('market/service/stock-kline/ingest','POST',{...f.batch(w2),authority:b.authority},f.machine('linux'))).status,200);
    assert.equal((await f.json<{duplicate:boolean}>('market/service/stock-kline/ingest','POST',batch,f.machine('mac'))).duplicate,true,'recent committed receipts survive another host writing');
    const back=await f.takeover('mac',2);assert.equal(back.state.generation,3);
    assert.equal((await f.call('market/service/stock-kline/ingest','POST',{...f.batch(w2),batch:2,authority:b.authority},f.machine('linux'))).status,409);
    await f.expire();const rollback=await f.claimHost('mac');assert.equal(rollback.authority.generation,3);
    const w3=(await f.json<{work:Work[]}>('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector',authority:rollback.authority},f.machine('mac'))).work[0];assert.notEqual(w3.epoch,w2.epoch);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM stock_kline_series').first<{n:number}>())!.n,1);
    const race=await Promise.all([f.call('collector/takeover','POST',{hostId:'linux',expectedGeneration:3}),f.call('collector/takeover','POST',{hostId:'mac',expectedGeneration:3})]);
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  }finally{await f.mf.dispose();}
});
