import type {Instrument} from '../watchlist/types';
import type {FinancialPeriod, Material, Meeting, PeriodMaterials} from './types';
import {cleanText, publicUrl, sourceJson, sourceText} from './upstream';
import {alternateChinaMaterials} from './notices';
import {secIssue, secReports} from './sec-reports';
export {secReports} from './sec-reports';

const ir: Record<string, string> = {
  AAPL:'https://investor.apple.com/', NVDA:'https://investor.nvidia.com/events-and-presentations/events-and-presentations/default.aspx',
  MSFT:'https://www.microsoft.com/en-us/investor/earnings', TSLA:'https://ir.tesla.com/',
  PDD:'https://investor.pddholdings.com/financial-information/quarterly-results',
  AMZN:'https://ir.aboutamazon.com/quarterly-results/default.aspx', META:'https://investor.atmeta.com/',
  GOOGL:'https://abc.xyz/investor/', GOOG:'https://abc.xyz/investor/', KO:'https://investors.coca-colacompany.com/',
  '00700':'https://www.tencent.net.cn/zh-hk/investors/results/', '01211':'https://www.bydglobal.com/cn/investor-relations',
  '09988':'https://www.alibabagroup.com/en-US/ir-financial-reports-financial-results', BABA:'https://www.alibabagroup.com/en-US/ir-financial-reports-financial-results',
  '600519':'https://www.moutai.com.cn/mtgf/tzzgx/gsgg/index.html', '002594':'https://www.bydglobal.com/cn/investor-relations',
  '300750':'https://www.catl.com/investors/',
};
export function directories(stock: Instrument): Material[] {
  const url = ir[stock.code];
  return [
    ...(url ? [{title:'公司投资者关系',url,source:stock.name}] : []),
    stock.market==='US'
      ? {title:'SEC 财报检索',url:'https://www.sec.gov/edgar/search/#/q=' + encodeURIComponent(stock.code),source:'美国 SEC'}
      : stock.market==='HK'
        ? {title:'披露易公告检索',url:'https://www1.hkexnews.hk/search/titlesearch.xhtml?lang=zh',source:'港交所披露易'}
        : {title:'公司披露公告',url:'https://www.cninfo.com.cn/new/fulltextSearch?keyWord=' + stock.code,source:'巨潮资讯'},
  ];
}
const empty = (end: string): PeriodMaterials => ({end,reports:[],meetings:[],issues:[],checkedAt:new Date().toISOString(),stale:false});
const linksIn = (html: string, base: string) => [...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
  .flatMap(m=>{const url=publicUrl(m[1],base);return url ? [{title:cleanText(m[2]),url}] : [];});

export async function microsoft(period: FinancialPeriod) {
  const result = empty(period.end);
  // Microsoft's fiscal year ends in June. Its Q4 release covers both Q4 and the full fiscal year.
  const quarters: Record<string,string> = {'09-30':'Q1','12-31':'Q2','03-31':'Q3','06-30':'Q4'};
  const quarter = quarters[period.end.slice(5)];
  if (!quarter) return result;
  const year = String(Number(period.end.slice(0,4)) + (quarter==='Q1' || quarter==='Q2' ? 1 : 0));
  const root = 'https://www.microsoft.com/en-us/investor/';
  const url = root + 'earnings/fy-' + year + '-' + quarter.toLowerCase() + '/press-release-webcast';
  const html = await sourceText(url);
  if (!html.includes('Earnings Release FY' + year.slice(-2) + ' ' + quarter)) return result;
  result.reports.push({title:'业绩公告',url,source:'微软投资者关系',language:'英文',format:'网页'});
  const deck = /<li\b[^>]*link="([^"]+)"[^>]*>\s*Earnings Call Slides/i.exec(html);
  if (deck) {
    const address = publicUrl(deck[1]);
    if (address) result.reports.push({title:'业绩演示',url:address,source:'微软投资者关系',language:'英文',format:'演示稿'});
  }
  const transcript = root + 'events/fy-' + year + '/earnings-fy-' + year + '-' + quarter.toLowerCase();
  const callHtml = await sourceText(transcript);
  if (/earnings conference call/i.test(callHtml)) {
    const text=cleanText(callHtml);
    const amy=text.indexOf('AMY HOOD:');
    const remarks=amy>=0 ? text.slice(amy+9).split(/JONATHAN NEILSON:|SATYA NADELLA:/)[0] : '';
    const explanation=remarks.match(/(?:Business trends|In Azure,|Capital expenditure|Gross margin|We continue to)[^.?!]{30,}[.?!]/i)?.[0];
    const excerpt=explanation ? {speaker:'Amy Hood',text:explanation.split(/\s+/).slice(0,16).join(' ')+'…',url:transcript} : undefined;
    const questions=[...text.matchAll(/([A-Z][A-Z .-]{3,35}), (Morgan Stanley|Bernstein|Goldman Sachs|UBS|JPMorgan):/g)]
      .slice(0,2).map(m=>({speaker:m[1].trim().toLowerCase().replace(/\b\w/g,c=>c.toUpperCase())+' · '+m[2],url:transcript}));
    result.meetings.push({title:'FY'+year+' '+quarter+' 业绩电话会',kind:'业绩电话会',excerpt,questions,
      materials:[{title:'官方文字稿与问答',url:transcript,source:'微软投资者关系',language:'英文',format:'网页'},
        ...result.reports.filter(r=>r.title==='业绩演示')]});
  }
  return result;
}

const digits: Record<string,string> = {零:'0',〇:'0',一:'1',二:'2',三:'3',四:'4',五:'5',六:'6',七:'7',八:'8',九:'9'};
export async function tencent(period: FinancialPeriod) {
  const result = empty(period.end), directory = 'https://www.tencent.net.cn/zh-hk/investors/results/';
  const html = await sourceText(directory);
  const headings = [...html.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi)];
  const quarter = Math.ceil(Number(period.end.slice(5,7))/3);
  for (let i=0;i<headings.length;i++) {
    const h = headings[i], title = cleanText(h[1]).replace(/[零〇一二三四五六七八九]/g,c=>digits[c]);
    if (!title.includes(period.end.slice(0,4)) || !title.includes('業績')) continue;
    if (!(quarter===4 ? /年度|第4季/.test(title) : title.includes('第'+quarter+'季'))) continue;
    const block = html.slice(h.index!+h[0].length,headings[i+1]?.index || html.length);
    const materials = linksIn(block,directory).filter(l=>/業績新聞|業績演示|港交所公告/.test(l.title)).map(l=>({
      ...l, title: l.title==='港交所公告' ? '业绩公告' : l.title==='業績演示' ? '业绩演示' : '业绩新闻稿',
      source:'腾讯投资者关系',format:l.url.includes('.pdf') ? 'PDF' : '网页',
    }));
    result.reports.push(...materials);
    const call = linksIn(block,directory).find(l=>/電話會/.test(l.title));
    if (call) {
      let available = false;
      try {available = (await fetch(call.url,{method:'HEAD',signal:AbortSignal.timeout(5000)})).ok;} catch { /* Keep the official directory usable. */ }
      result.meetings.push({title:period.label + ' 业绩电话会',kind:'业绩电话会',
        materials:[available ? {...call,title:'官方电话会入口',source:'腾讯投资者关系',format:'活动页'} :
          {title:'查看官方活动目录',url:directory,source:'腾讯投资者关系',format:'目录'},...materials.filter(m=>m.title==='业绩演示')]});
      if (!available) result.issues.push('本期回放链接暂不可用，可查看官方活动目录和业绩演示。');
    }
    break;
  }
  return result;
}

export async function pdd(period: FinancialPeriod) {
  const result = empty(period.end);
  const quarter = {'03-31':1,'06-30':2,'09-30':3,'12-31':4}[period.end.slice(5)];
  if (!quarter) return result;
  const year = period.end.slice(0,4);
  const root = 'https://investor.pddholdings.com';
  const directory = root + '/financial-information/quarterly-results';
  const annualDirectory = root + '/financial-information/annual-reports';
  const [quarterly,annual] = await Promise.allSettled([
    sourceText(directory), quarter===4 ? sourceText(annualDirectory) : Promise.resolve(''),
  ]);
  if (quarterly.status==='fulfilled') {
    const headings = [...quarterly.value.matchAll(/<h([45])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
    let reportedYear = '';
    for (let i=0;i<headings.length;i++) {
      const heading = headings[i], title = cleanText(heading[2]);
      if (heading[1]==='4') {reportedYear=title; continue;}
      if (reportedYear!==year || title!=='Q'+quarter+' Earnings') continue;
      const block = quarterly.value.slice(heading.index!+heading[0].length,headings[i+1]?.index);
      const links = linksIn(block,directory).filter(link=>new URL(link.url).origin===root);
      const release = links.find(link=>link.title==='Earnings Release' && new URL(link.url).pathname.startsWith('/static-files/'));
      if (release) result.reports.push({...release,title:'业绩公告',source:'拼多多投资者关系',language:'英文',format:'PDF'});
      const webcast = links.find(link=>link.title==='Webcast' && new URL(link.url).pathname.startsWith('/events/event-details/'));
      if (webcast) result.meetings.push({title:'FY'+year+' Q'+quarter+' 业绩电话会',kind:'业绩电话会',
        materials:[{...webcast,title:'官方电话会与回放入口',source:'拼多多投资者关系',language:'英文',format:'活动页'}]});
      break;
    }
  } else result.issues.push('本期业绩公告与电话会暂未取到，可查看拼多多投资者关系目录。');
  if (annual.status==='fulfilled') {
    const report = linksIn(annual.value,annualDirectory).find(link=>
      new URL(link.url).origin===root && new URL(link.url).pathname.startsWith('/static-files/') &&
      [year+' Annual Report','Pinduoduo Inc. '+year+' Annual Report','PDD Holdings Inc. '+year+' Annual Report'].includes(link.title));
    if (report) result.reports.push({...report,title:'年度报告 20-F',source:'拼多多投资者关系',language:'英文',format:'PDF'});
  } else result.issues.push('本期年度报告暂未取到，可查看拼多多年度报告目录。');
  return result;
}

type Announcement = {secCode:string;orgId?:string;announcementTitle:string;adjunctUrl:string;announcementTime:number};
type CnInfo = {announcements?: Announcement[]};
let chinaIssuers: Promise<{code:string;orgId:string}[]> | undefined;
async function chinaIssuer(code:string) {
  chinaIssuers ||= sourceJson<{stockList:{code:string;orgId:string}[]}>('https://www.cninfo.com.cn/new/data/szse_stock.json')
    .then(value=>value.stockList).catch(error=>{chinaIssuers=undefined;throw error;});
  return (await chinaIssuers).find(item=>item.code===code);
}
export async function chinaAnnouncements(stock: Instrument, period: FinancialPeriod) {
  const result = empty(period.end);
  const year=period.end.slice(0,4), quarter=Math.ceil(Number(period.end.slice(5,7))/3);
  const end=new Date(Date.parse(period.end)+370*86400000).toISOString().slice(0,10);
  const issuer=await chinaIssuer(stock.code);
  if (!issuer) throw Error('ISSUER_MAPPING_UNAVAILABLE');
  const query = (searchkey:string,category='')=>sourceJson<CnInfo>('https://www.cninfo.com.cn/new/hisAnnouncement/query', {
    method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Referer':'https://www.cninfo.com.cn/'},
    body:new URLSearchParams({stock:stock.code+','+issuer.orgId,tabName:'fulltext',column:stock.venue==='SH'?'sse':stock.venue==='BJ'?'':'szse',
      pageSize:'30',pageNum:'1',searchkey,category,seDate:period.end+'~'+end,isHLtitle:'false'}),
  });
  const responses=await Promise.allSettled([query('','category_ndbg_szsh;category_bndbg_szsh;category_sjdbg_szsh;category_yjdbg_szsh;'),query('业绩说明会')]);
  const announcements=responses.flatMap(r=>r.status==='fulfilled'&&Array.isArray(r.value.announcements)?r.value.announcements:[]);
  if (responses.every(r=>r.status==='rejected')) throw Error('ANNOUNCEMENTS_UNAVAILABLE');
  if (responses.some(r=>r.status==='rejected')) result.issues.push('部分公告暂未取到，可查看公司披露目录。');
  const periodWord = quarter===4 ? /年度|年报/ : quarter===2 ? /半年度|半年报|中期/ : quarter===1 ? /一季度|第一季度/ : /三季度|第三季度/;
  const seen=new Set<string>();
  for (const item of announcements) {
    const title=cleanText(item.announcementTitle).replace(/\s/g,'');
    if (item.secCode!==stock.code || !title.includes(year) || !periodWord.test(title)) continue;
    const url=publicUrl(item.adjunctUrl,'https://static.cninfo.com.cn/');
    if (!url || !/^https:\/\/static\.cninfo\.com\.cn\/finalpage\//.test(url)) continue;
    if(seen.has(url))continue;
    seen.add(url);
    const material={title,url,source:'巨潮资讯',language:'中文',format:'PDF',published:new Date(item.announcementTime).toISOString().slice(0,10)};
    if (/业绩说明会/.test(title)) {
      result.meetings.push({title,kind:'业绩说明会',materials:[material]});
    } else if (/报告/.test(title) && !/董事|监事|审计|法律|独立|摘要|会计|问询|提示/.test(title)) {
      result.reports.push(material);
    }
  }
  result.reports=result.reports.slice(0,6);
  result.meetings=result.meetings.slice(0,5);
  return result;
}

export async function materials(stock: Instrument, period: FinancialPeriod) {
  if (stock.market==='CN') {
    try {return await chinaAnnouncements(stock,period);}
    catch {return alternateChinaMaterials(stock,period);}
  }
  if (stock.market==='HK') return stock.code==='00700' || stock.code==='80700' ? tencent(period) : empty(period.end);
  const company = stock.code==='MSFT' ? microsoft(period) : stock.code==='PDD' ? pdd(period) : Promise.resolve(empty(period.end));
  const results=await Promise.allSettled([secReports(stock,period),company]);
  const result=empty(period.end);
  for (const [index,item] of results.entries()) {
    if (item.status==='fulfilled') {
      result.reports.push(...item.value.reports);result.meetings.push(...item.value.meetings);result.issues.push(...item.value.issues);
    } else result.issues.push(index===0 ? secIssue(item.reason) :
      '公司原始材料暂未取到，可从投资者关系目录查阅。');
  }
  return result;
}
