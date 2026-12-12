import {env} from 'cloudflare:workers';
import {bindings} from '../storage/bindings';
import {writeAudit} from '../storage/audit';
import {AccessError} from '../access';
import {digest,equal} from '../access-crypto';

const KEY='collector:authority';
const LEASE_MS=12000;
const bad=(code:string,message:string,status=409):never=>{throw new AccessError(code,status,message);};
export type CollectorAuthority={hostId:string;generation:number;collectorId:string;targetOrigin:string;leaseId:string};
export type CollectorState={hostId:string;generation:number;targetOrigin:string;notBefore:number;collectorId:string|null;leaseId:string|null;leaseUntil:number;changedAt:string};
export type CollectorFence={sql:string;args:(string|number)[];authority:CollectorAuthority|null};
export const legacyCollectorFence=():CollectorFence=>({sql:`NOT EXISTS(SELECT 1 FROM app_state WHERE key='${KEY}')`,args:[],authority:null});
function hosts():Record<string,string>{
  const raw=(env as Cloudflare.Env & {COLLECTOR_HOST_CREDENTIALS?:string}).COLLECTOR_HOST_CREDENTIALS;
  if(!raw)return {};
  try{
    const value=JSON.parse(raw) as Record<string,unknown>;
    if(!value||Array.isArray(value)||Object.keys(value).length>16||!Object.entries(value).every(([id,hash])=>/^[a-zA-Z0-9_-]{1,64}$/.test(id)&&typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))||new Set(Object.values(value)).size!==Object.keys(value).length)throw Error();
    return value as Record<string,string>;
  }catch{return bad('COLLECTOR_CONFIG_INVALID','采集主机授权配置无效',503);}
}
async function host(request:Request){
  const configured=hosts(),id=request.headers.get('x-fomo-collector-host')||'',token=request.headers.get('x-fomo-collector-token')||'';
  if(!configured[id]||!/^[a-f0-9]{64}$/.test(token)||!equal(await digest(token),configured[id]))bad('COLLECTOR_FORBIDDEN','采集主机凭证无效或未授权',403);
  if(request.headers.has('origin')||request.headers.get('sec-fetch-site')==='cross-site')bad('COLLECTOR_FORBIDDEN','采集入口拒绝浏览器请求',403);
  return id;
}
function origin(request:Request){return new URL(request.url).origin;}
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))bad('COLLECTOR_AUTHORITY_REQUIRED','需要采集主机代次和租约',422);return value as Record<string,unknown>;}
function token(value:unknown):CollectorAuthority{
  const v=object(value);
  if(Object.keys(v).some(k=>!['hostId','generation','collectorId','targetOrigin','leaseId'].includes(k))||typeof v.hostId!=='string'||!Number.isSafeInteger(v.generation)||Number(v.generation)<1||typeof v.collectorId!=='string'||!(/^[a-zA-Z0-9_-]{8,80}$/).test(v.collectorId)||typeof v.targetOrigin!=='string'||typeof v.leaseId!=='string'||!(/^[a-f0-9-]{36}$/).test(v.leaseId))bad('COLLECTOR_AUTHORITY_REQUIRED','采集主机代次或租约无效',422);
  return v as CollectorAuthority;
}
export async function collectorStatus(){
  const row=await bindings().db.prepare('SELECT value FROM app_state WHERE key=?').bind(KEY).first<{value:string}>();
  const state=row?JSON.parse(row.value) as CollectorState:null;
  return {version:2,state,hosts:Object.keys(hosts()),serverTime:Date.now()};
}
export async function collectorGuard(request:Request,input?:unknown):Promise<CollectorFence>{
  // Removing deployment configuration must not restore a legacy write bypass.
  if(!Object.keys(hosts()).length){const fence=legacyCollectorFence();await assertCollectorFence(fence);return fence;}
  const id=await host(request);
  let supplied=input;
  if(supplied===undefined){try{supplied=JSON.parse(request.headers.get('x-fomo-collector-authority')||'null');}catch{bad('COLLECTOR_AUTHORITY_REQUIRED','采集主机租约格式无效',422);}}
  const authority=token(supplied);
  if(authority.hostId!==id||authority.targetOrigin!==origin(request))bad('COLLECTOR_FORBIDDEN','采集主机或目标站点不匹配',403);
  return {authority,sql:`EXISTS(SELECT 1 FROM app_state WHERE key='${KEY}' AND json_extract(value,'$.hostId')=? AND json_extract(value,'$.generation')=? AND json_extract(value,'$.collectorId')=? AND json_extract(value,'$.targetOrigin')=? AND json_extract(value,'$.leaseId')=? AND json_extract(value,'$.notBefore')<=unixepoch('subsec')*1000 AND json_extract(value,'$.leaseUntil')>unixepoch('subsec')*1000)`,args:[authority.hostId,authority.generation,authority.collectorId,authority.targetOrigin,authority.leaseId]};
}
export async function assertCollectorFence(fence:CollectorFence){
  const row=await bindings().db.prepare(`SELECT 1 AS allowed WHERE ${fence.sql}`).bind(...fence.args).first();
  if(!row)bad('COLLECTOR_FENCED','采集写入权已撤销、尚未生效或实例租约已过期');
}
export async function collectorWork(request:Request,input:unknown){
  const id=await host(request),v=object(input),now=Date.now();
  if(Object.keys(v).some(k=>k!=='collectorId')||typeof v.collectorId!=='string'||!(/^[a-zA-Z0-9_-]{8,80}$/).test(v.collectorId))bad('INVALID_COLLECTOR','采集实例标识无效',422);
  const row=await bindings().db.prepare('SELECT value FROM app_state WHERE key=?').bind(KEY).first<{value:string}>();
  if(!row)throw new AccessError('COLLECTOR_NOT_ASSIGNED',409,'所有者尚未授予主机采集权');
  const previous=JSON.parse(row.value) as CollectorState;
  if(previous.hostId!==id||previous.targetOrigin!==origin(request)||previous.notBefore>now)bad('COLLECTOR_FENCED','该主机尚未获准接管');
  if(previous.leaseUntil>now&&previous.collectorId!==v.collectorId)bad('COLLECTOR_INSTANCE_BUSY','当前主机的另一采集实例仍持有租约');
  const next={...previous,collectorId:v.collectorId as string,leaseUntil:now+LEASE_MS,leaseId:previous.leaseUntil>now&&previous.collectorId===v.collectorId?previous.leaseId!:crypto.randomUUID()};
  const changed=await bindings().db.prepare('UPDATE app_state SET value=? WHERE key=? AND value=? RETURNING value').bind(JSON.stringify(next),KEY,row.value).first();
  if(!changed)bad('COLLECTOR_CLAIM_CONFLICT','采集权已变化，请重新领取');
  const authority:CollectorAuthority={hostId:id,generation:next.generation,collectorId:next.collectorId,targetOrigin:next.targetOrigin,leaseId:next.leaseId};
  return {version:2,authority,leaseUntil:next.leaseUntil,serverTime:now,nextPollMs:2000};
}
export async function takeoverCollector(request:Request,input:unknown,actor:string){
  const v=object(input),configured=hosts(),now=Date.now();
  if(Object.keys(v).some(k=>!['hostId','expectedGeneration'].includes(k))||typeof v.hostId!=='string'||!configured[v.hostId]||!Number.isSafeInteger(v.expectedGeneration)||Number(v.expectedGeneration)<0)bad('INVALID_TAKEOVER','请提供已配置主机及当前代次',422);
  const db=bindings().db,row=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(KEY).first<{value:string}>(),old=row?JSON.parse(row.value) as CollectorState:null;
  if((old?.generation||0)!==v.expectedGeneration)bad('COLLECTOR_GENERATION_CHANGED','主机授权已变化，请重新读取');
  const state:CollectorState={hostId:v.hostId as string,generation:(old?.generation||0)+1,targetOrigin:origin(request),notBefore:Math.max(now,old?.leaseUntil||0),collectorId:null,leaseId:null,leaseUntil:0,changedAt:new Date(now).toISOString()};
  const changed=row?await db.prepare('UPDATE app_state SET value=? WHERE key=? AND value=?').bind(JSON.stringify(state),KEY,row.value).run():await db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)').bind(KEY,JSON.stringify(state)).run();
  if(changed.meta.changes!==1)bad('COLLECTOR_GENERATION_CHANGED','主机授权已变化，请重新读取');
  await writeAudit('collector_takeover',actor,state.hostId+':'+state.generation);
  return {version:2,state,serverTime:now};
}
