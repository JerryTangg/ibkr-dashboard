import {bindings} from '../storage/bindings';
import {AccessError} from '../access';
import {findInstrument} from '../watchlist/catalog';
import type {Instrument} from '../watchlist/types';
import {attachComparisons} from './indicators';
import {officialRoe, roeVersion, type RoeDocument} from './official-roe';
import {priorPeriod} from './periods';
import type {DisclosedIndicators, FinancialPeriod, Research} from './types';

const inflight=new Map<string,Promise<RoeDocument>>();
async function readRoe(stock:Instrument,end:string,refresh=false):Promise<RoeDocument> {
  const key='research-roe:'+roeVersion+':'+stock.id+':'+end,db=bindings().db;
  const saved=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();
  const old=saved?JSON.parse(saved.value) as RoeDocument&{attemptedAt?:string}:null;
  const age=old?Date.now()-Date.parse(old.attemptedAt||old.checkedAt):Infinity;
  if(old && age<(refresh?10_000:Object.keys(old.values).length?24*3600_000:120_000))return old;
  if(!inflight.has(key))inflight.set(key,(async()=>{
    let next:RoeDocument;
    try {next=await officialRoe(stock,end,async(hash,bytes)=>{
      await bindings().bucket.put('research/official-roe/'+hash+'.pdf',bytes,{httpMetadata:{contentType:'application/pdf'}});
    });}
    catch {next={end,values:{},checkedAt:new Date().toISOString(),stale:false,issues:['官方原文暂时无法核验，保留已收录值；可打开本季报表。']};}
    const attemptedAt=new Date().toISOString();
    if(Object.keys(next.values).length) {
      const source=Object.values(next.values)[0]?.source;
      // Immutable source versions stay available when an issuer revises a report.
      if(source)await db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)')
        .bind(key+':revision:'+source.documentHash,JSON.stringify(next)).run();
      if(old && Object.keys(old.values).some(mode=>!next.values[mode as keyof typeof next.values]))
        next={...next,values:{...old.values,...next.values},stale:true,issues:[...next.issues,'部分期间的加权 ROE 沿用上次已核实原文。']};
    } else if(old && Object.keys(old.values).length)next={...old,stale:true,issues:next.issues};
    await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .bind(key,JSON.stringify({...next,attemptedAt})).run();
    return next;
  })().finally(()=>inflight.delete(key)));
  return inflight.get(key)!;
}

export async function readEvidence(id:string,hash:string,end:string) {
  if(!findInstrument(id) || !/^[a-f0-9]{64}$/.test(hash) || !/^\d{4}-\d{2}-\d{2}$/.test(end))throw new AccessError('UNKNOWN_EVIDENCE',404,'未找到这一原文留存版本');
  const {db,bucket}=bindings();
  const keys=[roeVersion,'official-roe-2','official-roe-1'].map(version=>'research-roe:'+version+':'+id+':'+end+':revision:'+hash);
  const row=await db.prepare('SELECT value FROM app_state WHERE key IN (SELECT value FROM json_each(?)) LIMIT 1')
    .bind(JSON.stringify(keys)).first<{value:string}>();
  const document=row?JSON.parse(row.value) as RoeDocument:null;
  if(!document || !Object.values(document.values).some(r=>r?.source?.listingId===id && r.source.documentHash===hash))
    throw new AccessError('UNKNOWN_EVIDENCE',404,'未找到这一原文留存版本');
  const file=await bucket.get('research/official-roe/'+hash+'.pdf');
  if(!file)throw new AccessError('EVIDENCE_UNAVAILABLE',404,'这一原文留存暂不可用，可打开官方原文');
  return new Response(file.body,{headers:{'Content-Type':'application/pdf','Cache-Control':'private, no-store',
    'Content-Disposition':'inline; filename="verified-report-'+hash.slice(0,12)+'.pdf"','X-Content-Type-Options':'nosniff'}});
}

export async function disclosedIndicators(research:Research,selected:FinancialPeriod,refresh=false):Promise<DisclosedIndicators> {
  if(research.instrument.market!=='CN')return {periods:[],checkedAt:new Date().toISOString(),stale:false,issues:[]};
  const previous=priorPeriod(selected,research.periods),ends=[selected.end,...(previous?[previous.end]:[])];
  const documents=await Promise.all(ends.map(end=>readRoe(research.instrument,end,refresh)));
  const periods=structuredClone(research.periods);
  for(const document of documents)for(const p of periods.filter(p=>p.end===document.end)) {
    const value=document.values[p.mode];
    if(value)p.indicatorValues={...p.indicatorValues,weightedRoe:value};
    const comparisonNote=Object.values(document.values).find(r=>r?.source?.comparisonNote)?.source?.comparisonNote;
    const reading=p.indicatorValues?.weightedRoe;
    if(comparisonNote && reading)p.indicatorValues={...p.indicatorValues,weightedRoe:{...reading,comparisonNote}};
  }
  attachComparisons(periods,research.indicators||[]);
  return {periods:periods.filter(p=>ends.includes(p.end)).map(p=>({id:p.id,indicatorValues:{weightedRoe:p.indicatorValues?.weightedRoe||
    {value:null,change:null,reason:'当前数据源尚未收录本季加权 ROE'}}})),checkedAt:new Date().toISOString(),
    stale:documents.some(d=>d.stale),issues:documents.flatMap(d=>d.issues)};
}
