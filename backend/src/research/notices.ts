import type {Instrument} from '../watchlist/types';
import type {FinancialPeriod, Material, PeriodMaterials} from './types';
import {cleanText, publicUrl, sourceJson} from './upstream';

type Notice = {art_code:string;title:string;notice_date:string;codes:{stock_code:string}[]};
// The alternate source labels its own attachment host explicitly.
export async function alternateChinaMaterials(stock:Instrument, period:FinancialPeriod):Promise<PeriodMaterials> {
  const query=new URLSearchParams({sr:'-1',page_size:'100',page_index:'1',ann_type:'A',client_source:'web',stock_list:stock.code,
    begin_time:period.end,end_time:new Date(Date.parse(period.end)+370*86400000).toISOString().slice(0,10)});
  const data=await sourceJson<{data?:{list:Notice[]}}>('https://np-anotice-stock.eastmoney.com/api/security/ann?'+query);
  if(!Array.isArray(data.data?.list))throw Error('ANNOUNCEMENTS_UNAVAILABLE');
  const year=period.end.slice(0,4), quarter=Math.ceil(Number(period.end.slice(5,7))/3);
  const word=quarter===4?/年度|年报/:quarter===2?/半年度|半年报|中期/:quarter===1?/一季度|第一季度/:/三季度|第三季度/;
  const selected=data.data.list.filter(n=>n.codes?.some(c=>c.stock_code===stock.code)&&n.title.includes(year)&&word.test(n.title)&&
    /报告|业绩说明会/.test(n.title)&&!/董事|监事|审计|法律|摘要|会计|问询/.test(n.title)&&/^AN\d{18,24}$/.test(n.art_code)).slice(0,6);
  const responses=await Promise.allSettled(selected.map(async notice=>{
    const detail=await sourceJson<{data?:{art_code:string;attach_url:string}}>('https://np-cnotice-stock.eastmoney.com/api/content/ann?'+new URLSearchParams({art_code:notice.art_code,client_source:'web'}));
    const url=detail.data?.art_code===notice.art_code ? publicUrl(detail.data.attach_url) : null;
    if(!url||new URL(url).hostname!=='pdf.dfcfw.com')return null;
    return {title:cleanText(notice.title),url,source:'东方财富公告附件',language:'中文',format:'PDF',published:notice.notice_date.slice(0,10)} satisfies Material;
  }));
  const items=responses.flatMap(r=>r.status==='fulfilled'&&r.value?[r.value]:[]);
  return {end:period.end,reports:items.filter(m=>!m.title.includes('业绩说明会')),
    meetings:items.filter(m=>m.title.includes('业绩说明会')).map(m=>({title:m.title,kind:'业绩说明会',materials:[m]})),
    checkedAt:new Date().toISOString(),stale:false,issues:items.length?[]:['本期公告暂未取到，可查看公司披露目录。']};
}
