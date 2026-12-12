import {bindings} from '../storage/bindings';
import type {Instrument} from '../watchlist/types';
import {pdfPages} from './official-roe';
import {parseTencent} from './tencent-statements';
import {parseMicrosoft} from './microsoft-statements';
import {parseMoutai} from './moutai-segments';
import {statementVersion, type IssuerDocument, type SourceDocument} from './report-evidence';
import type {IssuerReport} from './issuer-reports';
import {AccessError} from '../access';

const pending=new Map<string,Promise<IssuerDocument>>();
export const sha=async(bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes).buffer))).map(v=>v.toString(16).padStart(2,'0')).join('');
const hosts=new Set(['www.tencent.com','static.www.tencent.com','www.hkexnews.hk','www.microsoft.com','static.cninfo.com.cn']);
async function fetchDocument(report:IssuerReport):Promise<{source:SourceDocument;bytes:Uint8Array;mime:string}> {
  const url=new URL(report.material.url);if(!hosts.has(url.hostname)||url.protocol!=='https:')throw Error('ISSUER_SOURCE_REJECTED');
  const response=await fetch(url,{headers:{'User-Agent':'Fomo personal issuer research dashboard'},signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error('ISSUER_SOURCE_HTTP_'+response.status);
  if(response.url&&!hosts.has(new URL(response.url).hostname))throw Error('ISSUER_SOURCE_REDIRECT');
  const reader=response.body?.getReader();if(!reader)throw Error('EMPTY_ISSUER_SOURCE');
  const chunks:Uint8Array[]=[];let length=0;
  while(true){const r=await reader.read();if(r.done)break;length+=r.value.length;if(length>12*1024*1024){await reader.cancel();throw Error('ISSUER_SOURCE_TOO_LARGE');}chunks.push(r.value);}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const pdf=new TextDecoder().decode(bytes.slice(0,5))==='%PDF-';
  if(report.adapter!=='microsoft'&&!pdf)throw Error('INVALID_ISSUER_PDF');
  const hash=await sha(bytes),source:SourceDocument={report:report.material,hash,checkedAt:new Date().toISOString(),pages:pdf?await pdfPages(bytes.slice(),16):[],
    ...(!pdf?{html:new TextDecoder().decode(bytes)}:{})};
  return {source,bytes,mime:pdf?'application/pdf':'text/html; charset=utf-8'};
}
export async function readIssuerDocument(stock:Instrument,report:IssuerReport,refresh=false):Promise<IssuerDocument> {
  const db=bindings().db,urlHash=await sha(new TextEncoder().encode(report.material.url)),key='research-issuer:'+statementVersion+':'+stock.id+':'+report.end+':'+urlHash;
  const saved=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();
  const old=saved?JSON.parse(saved.value) as IssuerDocument&{attemptedAt:string}:null;
  if(old&&Date.now()-Date.parse(old.attemptedAt||old.checkedAt)<(refresh?10000:old.stale?120000:86400000))return old;
  if(!pending.has(key))pending.set(key,(async()=>{
    let result:IssuerDocument;
    try {
      const {source,bytes,mime}=await fetchDocument(report);
      result=report.adapter==='tencent'?parseTencent(stock,report.end,source):report.adapter==='microsoft'?parseMicrosoft(stock,report.end,source):parseMoutai(stock,report.end,source);
      await bindings().bucket.put('research/statement-evidence/'+source.hash,bytes,{httpMetadata:{contentType:mime}});
      await db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)').bind('research-statement-evidence:'+stock.id+':'+source.hash,
        JSON.stringify({listingId:stock.id,hash:source.hash,mime,report:source.report,checkedAt:source.checkedAt})).run();
      const archive=(s:{archiveUrl?:string;page?:number})=>s.archiveUrl='/api/v1/research/'+encodeURIComponent(stock.id)+'/statement-evidence/'+source.hash+(s.page?'#page='+s.page:'');
      for(const cell of result.cells)archive(cell.source);
      for(const segment of result.segments){segment.sources.forEach(archive);segment.rows.forEach(row=>row.sources.forEach(archive));}
      const retainedCells=old?.cells.filter(c=>!result.cells.some(n=>n.metric===c.metric&&n.period.id===c.period.id))||[];
      const retainedSegments=old?.segments.filter(s=>!result.segments.some(n=>n.period.id===s.period.id&&n.dimension===s.dimension))||[];
      if(retainedCells.length||retainedSegments.length)result={...result,cells:[...result.cells,...retainedCells],segments:[...result.segments,...retainedSegments],stale:true,
        issues:[...result.issues,'公告核验：部分科目尚未能重新核实，沿用上次已核实原文及其版本。']};
      await db.prepare('INSERT OR IGNORE INTO app_state(key,value) VALUES(?,?)').bind(key+':revision:'+source.hash,JSON.stringify(result)).run();
    } catch(error) {
      const code=error instanceof Error?error.message:'SOURCE_UNAVAILABLE';
      const reason=code.includes('LAYOUT')||code.includes('TABLE_UNRECOGNIZED')?'这份公告的表格版式尚未核实':code.includes('IDENTITY')||code.includes('PERIOD')?'公告的公司或期间尚未能核实':code.includes('RECONCILIATION')?'公告金额的口径核对尚未通过':
        code.includes('HTTP_')?'官方公告暂时不可用（HTTP '+code.split('HTTP_')[1]+'）':'本次暂未能核对公告';
      const issue='公告核验：'+reason+'，可重新加载或查看官方原文。';
      result=old&&(old.cells.length||old.segments.length)?{...old,stale:true,issues:[issue]}:
        {cells:[],segments:[],checkedAt:new Date().toISOString(),stale:true,issues:[issue]};
    }
    await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .bind(key,JSON.stringify({...result,attemptedAt:new Date().toISOString()})).run();
    return result;
  })().finally(()=>pending.delete(key)));
  return pending.get(key)!;
}
export async function statementEvidence(id:string,hash:string) {
  const record=await bindings().db.prepare('SELECT value FROM app_state WHERE key=?').bind('research-statement-evidence:'+id+':'+hash).first<{value:string}>();
  if(!record)throw new AccessError('UNKNOWN_EVIDENCE',404,'未找到这一原文留存版本');
  const meta=JSON.parse(record.value) as {listingId:string;mime:string};
  if(meta.listingId!==id)throw new AccessError('UNKNOWN_EVIDENCE',404,'未找到这一原文留存版本');
  const file=await bindings().bucket.get('research/statement-evidence/'+hash);
  if(!file)throw new AccessError('EVIDENCE_UNAVAILABLE',404,'这一原文留存暂不可用');
  // HTML archives are delivered as plain text to avoid active issuer content on
  // the private app origin. The official page remains the normal reading link.
  return new Response(file.body,{headers:{'Content-Type':meta.mime.startsWith('text/html')?'text/plain; charset=utf-8':meta.mime,
    'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff'}});
}
