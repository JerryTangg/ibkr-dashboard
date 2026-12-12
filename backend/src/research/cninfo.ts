import type {Instrument} from '../watchlist/types';
import type {Material} from './types';
import {cleanText, publicUrl, sourceJson} from './upstream';

type Announcement = {secCode:string;orgId?:string;announcementTitle:string;adjunctUrl:string;announcementTime:number};
let issuers:Promise<{code:string;orgId:string}[]>|undefined;
async function issuer(code:string) {
  issuers ||= sourceJson<{stockList:{code:string;orgId:string}[]}>('https://www.cninfo.com.cn/new/data/szse_stock.json')
    .then(value=>{if(!Array.isArray(value.stockList))throw Error('ISSUER_MAPPING_UNAVAILABLE');return value.stockList;})
    .catch(error=>{issuers=undefined;throw error;});
  const found=(await issuers).find(item=>item.code===code);
  if(!found || !/^[\w-]+$/.test(found.orgId))throw Error('ISSUER_MAPPING_UNAVAILABLE');
  return found;
}
export const reportCategory='category_ndbg_szsh;category_bndbg_szsh;category_sjdbg_szsh;category_yjdbg_szsh;';
export const reportTitle=(title:string)=>/报告/.test(title) && !/董事|监事|审计|法律|独立|摘要|会计|问询|提示|取消|英文|外文/.test(title);
export const chinaPeriodWord=(end:string)=>({'03-31':/一季度|第一季度/,'06-30':/半年度|半年报|中期/,
  '09-30':/三季度|第三季度/,'12-31':/年度|年报/}[end.slice(5)]);

export async function chinaNotices(stock:Instrument, from:string, to:string, searchkey='',category=reportCategory):Promise<Material[]> {
  const found=await issuer(stock.code);
  const result=await sourceJson<{announcements?:Announcement[]}>('https://www.cninfo.com.cn/new/hisAnnouncement/query',{
    method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Referer':'https://www.cninfo.com.cn/'},
    body:new URLSearchParams({stock:stock.code+','+found.orgId,tabName:'fulltext',column:stock.venue==='SH'?'sse':stock.venue==='BJ'?'':'szse',
      pageSize:'40',pageNum:'1',searchkey,category,seDate:from+'~'+to,isHLtitle:'false',sortName:'time',sortType:'desc'}),
  });
  if(!Array.isArray(result.announcements))throw Error('ANNOUNCEMENTS_UNAVAILABLE');
  const seen=new Set<string>();
  return result.announcements.flatMap(item=>{
    if(item.secCode!==stock.code || (item.orgId && item.orgId!==found.orgId) || !Number.isFinite(item.announcementTime))return [];
    const url=publicUrl(item.adjunctUrl,'https://static.cninfo.com.cn/');
    if(!url || !/^https:\/\/static\.cninfo\.com\.cn\/finalpage\/\d{4}-\d{2}-\d{2}\/[\w.-]+\.pdf$/i.test(url) || seen.has(url))return [];
    seen.add(url);
    const published=new Date(item.announcementTime+8*3600000).toISOString().slice(0,10);
    if(published<from || published>to)return [];
    return [{title:cleanText(item.announcementTitle).replace(/\s/g,''),url,source:'巨潮资讯',language:'中文',format:'PDF',published}];
  });
}
export async function chinaPeriodReports(stock:Instrument,end:string) {
  const word=chinaPeriodWord(end);
  if(!word)return [];
  const to=new Date(Date.parse(end)+370*86400000).toISOString().slice(0,10);
  return (await chinaNotices(stock,end,to)).filter(m=>m.title.includes(end.slice(0,4)) && word.test(m.title) && reportTitle(m.title))
    .sort((a,b)=>(b.published||'').localeCompare(a.published||''));
}
