import type {Instrument} from '../watchlist/types';
import type {FinancialPeriod, Material} from './types';
import {chinaNotices} from './cninfo';
import {cleanText, publicUrl, sourceText} from './upstream';

export type IssuerReport={end:string;material:Material;adapter:'tencent'|'microsoft'|'moutai'};
let tencentIndex:{at:number;pending:Promise<IssuerReport[]>}|undefined;
const digits:Record<string,string>={零:'0',〇:'0',一:'1',二:'2',三:'3',四:'4',五:'5',六:'6',七:'7',八:'8',九:'9'};
export function hasStatementAdapter(stock:Instrument) {return stock.id==='NASDAQ:MSFT'||stock.market==='HK'&&['00700','80700'].includes(stock.code);}
export async function tencentReports(refresh=false):Promise<IssuerReport[]> {
  if(!refresh&&tencentIndex&&Date.now()-tencentIndex.at<300_000)return tencentIndex.pending;
  const pending=(async()=>{
    const root='https://www.tencent.net.cn/zh-hk/investors/results/',html=await sourceText(root);
    const headings=[...html.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi)],reports:IssuerReport[]=[];
    for(let i=0;i<headings.length;i++) {
      const title=cleanText(headings[i][1]).replace(/[零〇一二三四五六七八九]/g,c=>digits[c]);
      const match=/(\d{4})年(?:第([1-4])季|年度)/.exec(title);if(!match||!title.includes('業績'))continue;
      const quarter=Number(match[2]||4),end=match[1]+'-'+['','03-31','06-30','09-30','12-31'][quarter];
      const block=html.slice(headings[i].index!+headings[i][0].length,headings[i+1]?.index||html.length);
      const link=[...block.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].find(m=>cleanText(m[2])==='港交所公告');
      const url=link?publicUrl(link[1],root):null;
      if(!url||!['www.tencent.com','static.www.tencent.com','www.hkexnews.hk'].includes(new URL(url).hostname))continue;
      if(reports.some(r=>r.end===end))continue;
      reports.push({end,adapter:'tencent',material:{title:match[1]+' 第'+quarter+'季业绩公告',url,source:'腾讯投资者关系',format:'PDF',language:'繁体中文',
        ...(/\/(\d{4})\/(\d{2})\//.test(url)?{published:url.match(/\/(\d{4})\/(\d{2})\//)![1]+'-'+url.match(/\/(\d{4})\/(\d{2})\//)![2]}:{})}});
    }
    return reports.sort((a,b)=>a.end.localeCompare(b.end));
  })();
  tencentIndex={at:Date.now(),pending};
  try{return await pending;}catch(error){tencentIndex=undefined;throw error;}
}
export function microsoftReport(p:FinancialPeriod):IssuerReport|undefined {
  const q=({'09-30':1,'12-31':2,'03-31':3,'06-30':4} as Record<string,number>)[p.end.slice(5)];
  if(!q)return;
  const fy=Number(p.end.slice(0,4))+(q<=2?1:0);
  if(p.fiscalYear&&p.fiscalYear!==fy||p.fiscalQuarter&&p.fiscalQuarter!==q)return;
  return {end:p.end,adapter:'microsoft',material:{title:'FY'+fy+' Q'+q+' 业绩公告',
    url:'https://www.microsoft.com/en-us/investor/earnings/fy-'+fy+'-q'+q+'/press-release-webcast',source:'微软投资者关系',format:'网页',language:'英文'}};
}
export async function moutaiReports(stock:Instrument,end:string):Promise<IssuerReport[]> {
  if(stock.id!=='SH:600519'||!end.endsWith('09-30'))return [];
  const to=new Date(Date.parse(end)+370*86400000).toISOString().slice(0,10);
  const notices=await chinaNotices(stock,end,to,end.slice(0,4)+'年第三季度','');
  return notices.filter(n=>n.title.includes(end.slice(0,4)+'年第三季度') && /主要经营数据|第三季度报告$|第三季度报告[（(]更正|第三季度报告[（(]修订/.test(n.title))
    .sort((a,b)=>(b.published||'').localeCompare(a.published||'')||Number(b.title.includes('经营数据'))-Number(a.title.includes('经营数据')))
    .map(material=>({end,adapter:'moutai',material}));
}
