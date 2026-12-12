import type {Instrument} from '../watchlist/types';
import type {LatestDisclosure, Material} from './types';
import {chinaNotices, reportTitle} from './cninfo';
import {secDocument, secFilings} from './sec-reports';
import {cleanText, publicUrl, sourceJson, sourceText} from './upstream';

export type DisclosureCandidate={material:Material;kind:'report'|'earnings';order:number};
export function disclosureLabel(item:DisclosureCandidate) {
  const title=item.material.title;
  if(item.kind==='earnings')return /年度|全年|annual/i.test(title)?'年度业绩公告':/中期|半年|interim/i.test(title)?'中期业绩公告':'季度业绩公告';
  if(/10-K|20-F|40-F/.test(title))return title;
  if(/10-Q/.test(title))return title;
  return /三季度|第三季度/.test(title)?'第三季度报告':/一季度|第一季度/.test(title)?'第一季度报告':
    /半年度|中期/.test(title)?'半年度报告':/年報|年报|年度/.test(title)?'年度报告':'定期财务报告';
}
export function validDate(value:string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
}
export function latestCandidate(items:DisclosureCandidate[],today=new Date().toISOString().slice(0,10)) {
  const seen=new Set<string>();
  return items.filter(item=>{
    const {published,url}=item.material;
    if(!published || !validDate(published) || published>today || !publicUrl(url) || seen.has(url))return false;
    seen.add(url);return true;
  }).sort((a,b)=>b.material.published!.localeCompare(a.material.published!) ||
    Number(a.kind==='earnings')-Number(b.kind==='earnings') || a.order-b.order)[0];
}
let hkIssuers:Promise<{i:number;c:string}[]>|undefined;
async function hongKong(stock:Instrument,from:string,to:string):Promise<DisclosureCandidate[]> {
  hkIssuers ||= sourceJson<{i:number;c:string}[]>('https://www1.hkexnews.hk/ncms/script/eds/activestock_sehk_e.json')
    .then(value=>{if(!Array.isArray(value))throw Error('HK_ISSUER_MAPPING_UNAVAILABLE');return value;})
    .catch(error=>{hkIssuers=undefined;throw error;});
  const issuer=(await hkIssuers).find(i=>i.c===stock.code);
  if(!issuer || !Number.isSafeInteger(issuer.i) || issuer.i<1)throw Error('HK_ISSUER_MAPPING_UNAVAILABLE');
  const params=new URLSearchParams({sortDir:'0',sortByOptions:'DateTime',category:'0',market:'SEHK',stockId:String(issuer.i),
    documentType:'-1',fromDate:from.replaceAll('-',''),toDate:to.replaceAll('-',''),title:'',searchType:'1',
    t1code:'-2',t2Gcode:'-2',t2code:'-2',rowRange:'100',lang:'zh'});
  const response=await sourceJson<{result:string}>('https://www1.hkexnews.hk/search/titleSearchServlet.do?'+params,
    {headers:{Referer:'https://www1.hkexnews.hk/search/titlesearch.xhtml'}});
  const rows=JSON.parse(response.result) as Record<string,string>[];
  if(!Array.isArray(rows))throw Error('HK_ANNOUNCEMENTS_UNAVAILABLE');
  return rows.flatMap((row,order)=>{
    const codes:string[]=cleanText(row.STOCK_CODE||'').match(/\b\d{5}\b/g)||[];
    if(!codes.includes(stock.code) || /多檔案|多档案/.test(row.FILE_INFO||''))return [];
    const title=cleanText(row.TITLE||''),category=cleanText(row.LONG_TEXT||'');
    if(/盈利預|盈利警|盈利预|盈利警|延遲|延迟|董事|更改|通知|刊發日期|刊发日期/.test(title))return [];
    const kind=/年報|年报|中期報告|中期报告|季度報告|季度报告|Annual Report|Interim Report/i.test(title)?'report':
      /季度業績|中期業績|年度業績|季度业绩|中期业绩|年度业绩/.test(category) || /業績公[佈告]|业绩公[布告]|results announcement/i.test(title)?'earnings':null;
    if(!kind)return [];
    const date=/^(\d{2})\/(\d{2})\/(\d{4})(?:\s|$)/.exec(row.DATE_TIME||'');
    const published=date?date[3]+'-'+date[2]+'-'+date[1]:'';
    const url=publicUrl(row.FILE_LINK||'','https://www1.hkexnews.hk/');
    if(!url || !/^https:\/\/www1\.hkexnews\.hk\/listedco\//.test(url) || !validDate(published))return [];
    return [{kind,order,material:{title,url,published,source:'港交所披露易',language:'中文',format:'PDF'}}];
  });
}
async function microsoftLatest():Promise<DisclosureCandidate[]> {
  const root='https://www.microsoft.com',directory=root+'/en-us/investor/earnings';
  const html=await sourceText(directory);
  const links=[...new Set([...html.matchAll(/(?:https:\/\/www\.microsoft\.com)?\/en-us\/investor\/earnings\/fy-\d{4}-q[1-4]\/press-release-webcast/gi)].map(m=>m[0]))]
    .sort((a,b)=>b.localeCompare(a));
  if(!links.length)return [];
  const url=publicUrl(links[0],root)!;
  const text=cleanText(await sourceText(url));
  const date=/REDMOND, Wash\.\s*[—–-]\s*([A-Za-z]+\s+\d{1,2},\s*\d{4})/.exec(text);
  if(!date || !/announced the following results for the quarter ended/.test(text))return [];
  const time=Date.parse(date[1]+' UTC');
  if(!Number.isFinite(time))return [];
  return [{kind:'earnings',order:10,material:{title:'季度业绩公告',url,source:'微软投资者关系',language:'英文',format:'网页',published:new Date(time).toISOString().slice(0,10)}}];
}
async function usReports(stock:Instrument):Promise<DisclosureCandidate[]> {
  const {cik,rows}=await secFilings(stock);
  if(!cik || !rows)return [];
  return rows.form.flatMap((form,i)=>/^(10-K|10-Q|20-F|40-F)(\/A)?$/.test(form) && validDate(rows.filingDate[i]) ? [{
    kind:'report' as const,order:i,material:{title:(/10-K|20-F|40-F/.test(form)?'年度 ':'季度 ')+form,
      url:secDocument(cik,rows,i),source:'美国 SEC',language:'英文',format:'网页',published:rows.filingDate[i]},
  }]:[]);
}
export async function fetchLatestDisclosure(stock:Instrument):Promise<LatestDisclosure> {
  const checkedAt=new Date().toISOString(),to=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const from=new Date(Date.parse(to)-550*86400000).toISOString().slice(0,10);
  const requests=stock.market==='CN' ? [chinaNotices(stock,from,to).then(items=>items.filter(m=>reportTitle(m.title))
    .map((material,order)=>({kind:'report' as const,material,order})))] :
    stock.market==='HK' ? [hongKong(stock,from,to)] : [usReports(stock),...(stock.code==='MSFT'?[microsoftLatest()]:[])];
  const results=await Promise.allSettled(requests),failed=results.some(r=>r.status==='rejected');
  const latest=latestCandidate(results.flatMap(r=>r.status==='fulfilled'?r.value:[]),to);
  return {id:stock.id,...(latest?{label:disclosureLabel(latest)}:{}),material:latest?.material||null,kind:latest?.kind||null,checkedAt,stale:failed,
    status:latest?'ready':failed?'error':'empty',...(failed?{reason:'部分官方披露来源暂时无法核对，请稍后重试。'}:{})};
}
