import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import type {PeriodMaterials,Research} from '../backend/src/research/types';

test('research and period materials require owner session and resolve exact listing and period without a ledger',{timeout:40000},async()=>{
  const built=await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*']});
  const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',
    compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'research-test'},r2Buckets:['BUCKET']});
  const hash=(s:string)=>createHash('sha256').update(s).digest('hex'),token='d'.repeat(64),owner='synthetic-owner';
  const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+token};
  const get=(path:string,extra={})=>mf.dispatchFetch('https://synthetic.test/api/v1/'+path,{headers:{...headers,...extra}});
  try {
    const db=await mf.getD1Database('DB');
    for(const file of ['0000_confused_lady_deathstrike','0001_bright_nicolaos','0002_access','0003_sync_lease','0004_source_archive','0005_ledger_views','0008_snapshot_integrity']){
      const sql=(await readFile('drizzle/'+file+'.sql','utf8')).replaceAll('--> statement-breakpoint','');
      await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
    }
    await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
    await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(hash(token),owner,'v',Date.now(),Date.now()).run();
    assert.equal((await get('research/NASDAQ%3AMSFT',{cookie:''})).status,423);
    assert.equal((await get('research/NASDAQ%3AMSFT',{'oai-authenticated-user-id':'different-owner'})).status,423);
    assert.equal((await get('research/HK%3A000000')).status,404);
    assert.equal((await get('research/%E0%A4')).status,400);
    const value:Research={instrument:{id:'NASDAQ:MSFT',venue:'NASDAQ',code:'MSFT',name:'合成名称',market:'US',currency:'USD'},
      periods:[{id:'2025-06-30:quarterly',label:'FY2025 Q4',mode:'quarterly',start:'2025-04-01',end:'2025-06-30',currency:'USD',standard:'美国会计准则',values:{}}],
      metrics:[],directories:[],source:{title:'Synthetic',url:'https://example.test/',source:'Synthetic'},
      checkedAt:new Date().toISOString(),stale:false,issues:[]};
    const docs:PeriodMaterials={end:'2025-06-30',reports:[{title:'合成公告',url:'https://example.test/q4',source:'Synthetic'}],
      meetings:[],checkedAt:value.checkedAt,stale:false,issues:[]};
    for(const [key,data] of [['research:v6:NASDAQ:MSFT',value],['research-materials:v3:NASDAQ:MSFT:2025-06-30:quarterly',docs]] as const)
      await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?)').bind(key,JSON.stringify(data)).run();
    assert.deepEqual(await (await get('research/NASDAQ%3AMSFT')).json(),value);
    assert.deepEqual(await (await get('research/NASDAQ%3AMSFT/materials?period=2025-06-30%3Aquarterly')).json(),docs);
    assert.equal((await get('research/NASDAQ%3AMSFT/materials?period=2024-06-30:quarterly')).status,404);
  } finally {await mf.dispose();}
});
