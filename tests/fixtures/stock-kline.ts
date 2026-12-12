import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import type {Bar,Identity,Interval,SourceStatus,ViewLease,Work} from '../../backend/src/stock-kline/types';

export const syntheticIdentity:Identity={provider:'futu',providerCode:'HK.00700',providerSecurityId:'700001',exchange:'HK',securityType:'STOCK',currency:'HKD',timeZone:'Asia/Hong_Kong',
  session:'RTH',adjustment:'qfq',timeSemantics:'start',factorFingerprint:'a'.repeat(64),evidence:{history:true,current:true,push:true,cashDividend:true,split:true,source:'Synthetic protocol evidence only'}};
export const syntheticStatus:SourceStatus={connection:'connected',permission:'realtime',delaySeconds:null,marketPhase:'open',reason:'合成验收行情',historyAvailable:true,liveAvailable:true,comparable:true};
export function syntheticBar(start='2026-12-11T06:10:00.000Z',patch:Partial<Bar>={}):Bar {
  return {barKey:start,tradingDate:start.slice(0,10),periodStart:start,periodEnd:new Date(Date.parse(start)+300000).toISOString(),sourceTimeKey:start.slice(0,10)+' '+new Date(Date.parse(start)+8*3600000).toISOString().slice(11,19),
    open:'401',high:'401.8',low:'400.8',close:'401.6',volumeShares:'124000',state:'confirmed',receivedAt:new Date().toISOString(),...patch};
}
let built:Promise<string>|undefined;
export async function createKlineFixture(options:{origin?:string;bindings?:Record<string,string>;script?:string}={}) {
  built??=build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers','node:*']}).then(r=>r.outputFiles[0].text);
  const sha=(s:string)=>createHash('sha256').update(s).digest('hex'),owner='synthetic-kline-owner',token='e'.repeat(64),machine='a'.repeat(64),origin=options.origin||'https://synthetic.test';
  const runtimeOptions={modules:true as const,script:options.script??await built,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:{DB:'kline-fixture'},r2Buckets:['BUCKET'],bindings:{MARKET_SERVICE_TOKEN_HASH:sha(machine),SEED_SERVICE_TOKEN_HASH:sha('b'.repeat(64)),...options.bindings}};
  const mf=new Miniflare(runtimeOptions);
  const changeBindings=(extra:Record<string,string>)=>mf.setOptions({...runtimeOptions,bindings:{...runtimeOptions.bindings,...extra}});
  const db=await mf.getD1Database('DB');
  const journal=JSON.parse(await readFile('drizzle/meta/_journal.json','utf8')) as {entries:{tag:string}[]};
  for(const {tag} of journal.entries){const sql=(await readFile('drizzle/'+tag+'.sql','utf8')).replaceAll('--> statement-breakpoint','');await db.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));}
  await db.prepare('INSERT INTO access_config VALUES(1,?,?,?,?,?)').bind(owner,'unused','unused','Synthetic?','v').run();
  await db.prepare('INSERT INTO access_sessions VALUES(?,?,?,?,?)').bind(sha(token),owner,'v',Date.now(),Date.now()).run();
  const headers={'oai-authenticated-user-id':owner,cookie:'__Host-fomo_access='+token,origin,'X-Fomo-Request':'1','X-Fomo-CSRF':sha('csrf:'+token),'Content-Type':'application/json'},service={'X-Fomo-Service-Token':machine};
  const call=(path:string,method='GET',body?:unknown,h:Record<string,string>=headers)=>mf.dispatchFetch(origin+'/api/v1/'+path,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});
  async function json<T>(path:string,method='GET',body?:unknown,h:Record<string,string>=headers):Promise<T>{const r=await call(path,method,body,h);const value=await r.json();if(!r.ok)throw new Error(r.status+' '+JSON.stringify(value));return value as T;}
  const open=(id='HK:00700',iv:Interval='5m',client=crypto.randomUUID())=>json<ViewLease>('stock-kline/views','POST',{listingId:id,interval:iv,clientViewId:client});
  const claim=()=>json<{work:Work[]}>('market/service/stock-kline/work','POST',{collectorId:'synthetic-collector'},service);
  function batch(w:Work,patch:Record<string,unknown>={}){return {collectorId:'synthetic-collector',seriesId:w.seriesId,epoch:w.epoch,batch:w.nextBatch,receivedAt:new Date().toISOString(),identity:syntheticIdentity,status:syntheticStatus,quote:{last:'402',previousSessionClose:'398',currency:'HKD',quoteAt:'2026-12-11T06:37:08.000Z',receivedAt:new Date().toISOString(),timeBasis:'source'},bars:[],gaps:[],...patch};}
  const ingest=(value:unknown)=>call('market/service/stock-kline/ingest','POST',value,service);
  async function initial(w:Work,bars=[syntheticBar()],patch:Record<string,unknown>={}){
    const history={taskId:w.tasks[0].id,page:0,done:true,exhausted:false,from:'2026-12-01T00:00:00.000Z',through:'2026-12-12T00:00:00.000Z',bars};
    const body=batch(w,{history,...patch}),r=await ingest(body),value=await r.json();if(!r.ok)throw Error(r.status+' '+JSON.stringify(value));w.nextBatch++;return body;
  }
  return {mf,db,call,json,headers,service,open,claim,batch,ingest,initial,sha,token,machine,owner,origin,changeBindings};
}
