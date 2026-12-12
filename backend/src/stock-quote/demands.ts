import {bindings} from '../storage/bindings';
import {findInstrument} from '../watchlist/catalog';

const key='stockquote:demands';
export type QuoteDemand={id:string;listingId:string;createdAt:number;expiresAt:number;after:number};
type Queue={items:QuoteDemand[]};
async function current(){const r=await bindings().db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();return {raw:r?.value??null,items:r?(JSON.parse(r.value) as Queue).items:[]};}

// One owner, at most twenty pending single-listing requests, deduplicated for
// two minutes. The provider sees only listing identity, never the question.
export async function demandQuote(listingId:string,retryAt=0):Promise<{demand?:QuoteDemand;retryAfterSeconds:number}> {
  for(let i=0;i<8;i++){
    const old=await current(),now=Date.now(),items=old.items.filter(x=>x.expiresAt>now);
    const found=items.find(x=>x.listingId===listingId);
    if(found){
      if(retryAt>found.after){found.after=retryAt;const result=await bindings().db.prepare('UPDATE app_state SET value=? WHERE key=? AND value=?').bind(JSON.stringify({items}),key,old.raw).run();if(result.meta.changes!==1)continue;}
      return {demand:found,retryAfterSeconds:Math.max(1,Math.ceil((Math.max(now+2000,found.after)-now)/1000))};
    }
    if(items.length>=20)return {retryAfterSeconds:Math.max(1,Math.ceil((Math.min(...items.map(x=>x.expiresAt))-now)/1000))};
    const demand:QuoteDemand={id:crypto.randomUUID(),listingId,createdAt:now,expiresAt:now+120000,after:retryAt};
    const result=await bindings().db.prepare(`INSERT INTO app_state(key,value) SELECT ?,? WHERE ? IS NULL
      ON CONFLICT(key) DO NOTHING`).bind(key,JSON.stringify({items:[...items,demand]}),old.raw).run();
    if(result.meta.changes===1)return {demand,retryAfterSeconds:Math.max(2,Math.ceil((retryAt-now)/1000))};
    if(old.raw!==null){const r=await bindings().db.prepare('UPDATE app_state SET value=? WHERE key=? AND value=?').bind(JSON.stringify({items:[...items,demand]}),key,old.raw).run();if(r.meta.changes===1)return {demand,retryAfterSeconds:Math.max(2,Math.ceil((retryAt-now)/1000))};}
  }
  return {retryAfterSeconds:2};
}
export async function activeQuoteDemands(){const now=Date.now();return (await current()).items.filter(x=>x.expiresAt>now&&x.after<=now).flatMap(d=>{const stock=findInstrument(d.listingId);return stock?[{...stock,demandId:d.id,demandExpiresAt:d.expiresAt}]:[];});}
export const demandScopeSql=`EXISTS(SELECT 1 FROM app_state dq,json_each(dq.value,'$.items') di WHERE dq.key='stockquote:demands' AND json_extract(di.value,'$.id')=? AND json_extract(di.value,'$.listingId')=? AND json_extract(di.value,'$.expiresAt')>? AND json_extract(di.value,'$.after')<=?)`;
