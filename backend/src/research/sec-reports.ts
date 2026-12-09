import issuerIndex from './sec-issuers.json';
import type {Instrument} from '../watchlist/types';
import type {FinancialPeriod, PeriodMaterials} from './types';
import {sourceJson} from './upstream';

type Stage = 'directory' | 'submissions';
type Failure = 'http' | 'timeout' | 'network' | 'response' | 'identity';
type SecTicker = {cik_str:number; ticker:string};
type Recent = {form:string[]; reportDate:string[]; accessionNumber:string[]; primaryDocument:string[]; filingDate:string[]};
type Submissions = {cik:string | number; tickers:string[]; filings?:{recent:Recent}};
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
  const cik = await issuerCik(stock);
  if (!cik) return result;
  if (!/^\d{10}$/.test(cik)) throw new SecSourceError('directory','identity');
  const filings = await secJson<Submissions>('https://data.sec.gov/submissions/CIK'+cik+'.json','submissions');
  if (String(filings?.cik).padStart(10,'0')!==cik || !Array.isArray(filings?.tickers) ||
    !filings.tickers.some(ticker=>typeof ticker==='string' && symbol(ticker)===symbol(stock.code)))
    throw new SecSourceError('submissions','identity');
  const rows = filings.filings?.recent;
  const columns = ['reportDate','accessionNumber','primaryDocument','filingDate'] as const;
  if (!rows || !Array.isArray(rows.form) || columns.some(key=>!Array.isArray(rows[key]) || rows[key].length!==rows.form.length))
    throw new SecSourceError('submissions','response');
  rows.form.forEach((form,i)=>{
    if (!/^(10-K|10-Q|20-F|40-F)(\/A)?$/.test(form) || rows.reportDate[i]!==period.end) return;
    if (!/^\d{10}-\d{2}-\d{6}$/.test(rows.accessionNumber[i]) || !/^[\w][\w.-]*$/.test(rows.primaryDocument[i]))
      throw new SecSourceError('submissions','response');
    const url = 'https://www.sec.gov/Archives/edgar/data/'+Number(cik)+'/'+rows.accessionNumber[i].replaceAll('-','')+'/'+rows.primaryDocument[i];
    result.reports.push({title:(/10-K|20-F|40-F/.test(form)?'年度 ':'季度 ')+form,url,source:'美国 SEC',language:'英文',format:'网页',published:rows.filingDate[i]});
  });
  return result;
}
