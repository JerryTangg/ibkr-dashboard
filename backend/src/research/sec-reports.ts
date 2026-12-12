import issuerIndex from './sec-issuers.json';
import type {Instrument} from '../watchlist/types';
import type {FinancialPeriod, PeriodMaterials} from './types';
import {sourceJson} from './upstream';

type Stage = 'directory' | 'submissions';
type Failure = 'http' | 'timeout' | 'network' | 'response' | 'identity';
type SecTicker = {cik_str:number; ticker:string};
export type Recent = {form:string[]; reportDate:string[]; accessionNumber:string[]; primaryDocument:string[]; filingDate:string[]};
type FilingFile = {name:string;filingFrom:string;filingTo:string};
type Submissions = {cik:string | number; tickers:string[]; filings?:{recent:Recent;files?:FilingFile[]}};
const ciks: Record<string,string> = issuerIndex.ciks;
const symbol = (ticker:string) => ticker.replaceAll('-','.');

class SecSourceError extends Error {
  constructor(readonly stage: Stage, readonly failure: Failure, readonly status?: number) {
    super('SEC_' + stage.toUpperCase() + '_' + failure.toUpperCase());
  }
}

async function secJson<T>(url:string, stage:Stage): Promise<T> {
  try {return await sourceJson<T>(url);}
  catch (error) {
    const status = error instanceof Error ? /^SOURCE_HTTP_(\d{3})$/.exec(error.message) : null;
    if (status) throw new SecSourceError(stage,'http',Number(status[1]));
    if (error instanceof Error && error.name==='TimeoutError') throw new SecSourceError(stage,'timeout');
    throw new SecSourceError(stage,error instanceof SyntaxError ? 'response' : 'network');
  }
}

async function issuerCik(stock:Instrument) {
  const known = ciks[symbol(stock.code)];
  if (known) return known;
  // A newly listed symbol can be resolved until the packaged index is refreshed.
  const tickers = await secJson<Record<string,SecTicker>>(issuerIndex.source,'directory');
  if (!tickers || typeof tickers!=='object' || Array.isArray(tickers)) throw new SecSourceError('directory','response');
  const entries = Object.values(tickers);
  if (!entries.length || entries.some(item=>typeof item?.ticker!=='string' || !Number.isSafeInteger(item.cik_str) ||
    item.cik_str<=0 || item.cik_str>=1e10)) throw new SecSourceError('directory','response');
  const issuer = entries.find(item=>symbol(item.ticker)===symbol(stock.code));
  if (!issuer) return null;
  return String(issuer.cik_str).padStart(10,'0');
}

export function secIssue(error:unknown) {
  if (!(error instanceof SecSourceError)) return 'SEC 定期报告暂未取到，可查看公司材料或 SEC 财报检索。';
  const stage = error.stage==='directory' ? 'SEC 证券目录' : 'SEC 公司申报记录';
  const explanations = {timeout:'请求超时',identity:'公司与证券标识不一致',response:'响应格式异常',network:'网络请求失败'};
  const detail = error.failure==='http' ? 'HTTP '+error.status : explanations[error.failure];
  return stage+'暂不可用（'+detail+'），可查看公司材料或 SEC 财报检索。';
}

export async function secReports(stock:Instrument, period:FinancialPeriod): Promise<PeriodMaterials> {
  const result:PeriodMaterials = {end:period.end,reports:[],meetings:[],issues:[],checkedAt:new Date().toISOString(),stale:false};
  const {cik,rows,files}=await secFilings(stock);
  if(!cik || !rows)return result;
  const add=(rows:Recent)=>rows.form.forEach((form,i)=>{
    if (!/^(10-K|10-Q|20-F|40-F)(\/A)?$/.test(form) || rows.reportDate[i]!==period.end) return;
    const url=secDocument(cik,rows,i);
    result.reports.push({title:(/10-K|20-F|40-F/.test(form)?'年度 ':'季度 ')+form,url,source:'美国 SEC',language:'英文',format:'网页',published:rows.filingDate[i]});
  });
  add(rows);
  if(!result.reports.length) {
    const through=new Date(Date.parse(period.end)+400*86400000).toISOString().slice(0,10);
    const matching=files.filter(file=>file.filingTo>=period.end && file.filingFrom<=through).slice(0,2);
    const segments=await Promise.allSettled(matching.map(async file=>{
      if(!new RegExp('^CIK'+cik+'-submissions-\\d{3}\\.json$').test(file.name))throw new SecSourceError('submissions','identity');
      const rows=await secJson<Recent>('https://data.sec.gov/submissions/'+file.name,'submissions');
      validateRows(rows);return rows;
    }));
    for(const segment of segments)if(segment.status==='fulfilled')add(segment.value);
    if(segments.some(r=>r.status==='rejected'))result.issues.push('部分 SEC 历史申报暂时未取到，可查看同一期公司材料。');
  }
  return result;
}
export function secDocument(cik:string,rows:Recent,index:number) {
  if(!/^\d{10}-\d{2}-\d{6}$/.test(rows.accessionNumber[index]) || !/^[\w][\w.-]*$/.test(rows.primaryDocument[index]))
    throw new SecSourceError('submissions','response');
  return 'https://www.sec.gov/Archives/edgar/data/'+Number(cik)+'/'+rows.accessionNumber[index].replaceAll('-','')+'/'+rows.primaryDocument[index];
}
function validateRows(rows:Recent|undefined):asserts rows is Recent {
  const columns = ['reportDate','accessionNumber','primaryDocument','filingDate'] as const;
  if (!rows || !Array.isArray(rows.form) || columns.some(key=>!Array.isArray(rows[key]) || rows[key].length!==rows.form.length))
    throw new SecSourceError('submissions','response');
}
export async function secFilings(stock:Instrument):Promise<{cik:string|null;rows:Recent|null;files:FilingFile[]}> {
  const cik = await issuerCik(stock);
  if (!cik) return {cik:null,rows:null,files:[]};
  if (!/^\d{10}$/.test(cik)) throw new SecSourceError('directory','identity');
  const filings = await secJson<Submissions>('https://data.sec.gov/submissions/CIK'+cik+'.json','submissions');
  if (String(filings?.cik).padStart(10,'0')!==cik || !Array.isArray(filings?.tickers) ||
    !filings.tickers.some(ticker=>typeof ticker==='string' && symbol(ticker)===symbol(stock.code)))
    throw new SecSourceError('submissions','identity');
  const rows = filings.filings?.recent;
  validateRows(rows);
  const files=filings.filings?.files||[];
  if(!Array.isArray(files) || files.some(file=>typeof file.name!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(file.filingFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(file.filingTo)))
    throw new SecSourceError('submissions','response');
  return {cik,rows,files};
}
