import Decimal from 'decimal.js';
import type {Instrument} from '../watchlist/types';
import type {FinancialMetric, FinancialMode, FinancialPeriod, Material} from './types';
import {sourceJson} from './upstream';
import {attachIndicators, type MainlandIndicatorRow} from './indicators';

type Row = Record<string, string | number | null>;
type Field = FinancialMetric & {cn: string; us: string; hk: string};
const fields: Field[] = [
  {id:'revenue', label:'营业收入', statement:'income', highlight:true, cn:'OPERATE_INCOME', us:'004001999', hk:'004001999'},
  {id:'cost', label:'营业成本', statement:'income', cn:'OPERATE_COST', us:'004003999', hk:'004005001'},
  {id:'gross', label:'毛利', statement:'income', cn:'', us:'004005999', hk:'004007999'},
  {id:'operating', label:'营业利润', statement:'income', highlight:true, cn:'OPERATE_PROFIT', us:'004009999', hk:'004010999'},
  {id:'profit', label:'净利润', statement:'income', cn:'NETPROFIT', us:'004013999', hk:'004012999'},
  {id:'parent', label:'归母净利润', statement:'income', highlight:true, cn:'PARENT_NETPROFIT', us:'004015999', hk:'004025002'},
  {id:'eps', label:'稀释每股收益', statement:'income', highlight:true, perShare:true, cn:'DILUTED_EPS', us:'004017004', hk:'004027003'},
  {id:'cash', label:'现金及现金等价物', statement:'balance', instant:true, cn:'MONETARYFUNDS', us:'004001001', hk:'004002010'},
  {id:'assets', label:'资产总额', statement:'balance', instant:true, cn:'TOTAL_ASSETS', us:'004005999', hk:'004009999'},
  {id:'liabilities', label:'负债总额', statement:'balance', instant:true, cn:'TOTAL_LIABILITIES', us:'004011999', hk:'004025999'},
  {id:'equity', label:'权益总额', statement:'balance', instant:true, cn:'TOTAL_EQUITY', us:'004017999', hk:'004036999'},
  {id:'parentEquity', label:'归母股东权益', statement:'balance', instant:true, cn:'TOTAL_PARENT_EQUITY', us:'004013999', hk:'004030999'},
  {id:'currentAssets', label:'流动资产', statement:'balance', instant:true, cn:'TOTAL_CURRENT_ASSETS', us:'004001999', hk:'004002999'},
  {id:'currentLiabilities', label:'流动负债', statement:'balance', instant:true, cn:'TOTAL_CURRENT_LIAB', us:'004007999', hk:'004011999'},
  {id:'operatingCash', label:'经营活动现金流净额', statement:'cash', cn:'NETCASH_OPERATE', us:'003999', hk:'003999'},
  {id:'investingCash', label:'投资活动现金流净额', statement:'cash', cn:'NETCASH_INVEST', us:'005999', hk:'005999'},
  {id:'financingCash', label:'筹资活动现金流净额', statement:'cash', cn:'NETCASH_FINANCE', us:'007999', hk:'007999'},
  {id:'capex', label:'购建长期资产支付的现金', statement:'cash', cn:'CONSTRUCT_LONG_ASSET', us:'005002', hk:'005005'},
];
type ProviderResult = {success: boolean; result?: {data: Row[]}; message?: string};
export const dateOnly = (value: unknown) => typeof value === 'string' ? value.slice(0, 10) : '';
const decimal = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? new Decimal(value).toString() : null;
const reportingCurrency = (value: unknown) => {
  const text=String(value || '');
  return ({人民币:'CNY',美元:'USD',港元:'HKD',港币:'HKD',日元:'JPY',欧元:'EUR',英镑:'GBP'} as Record<string,string>)[text] || text;
};

export function financeCode(stock: Instrument) {
  if (stock.market === 'HK') return stock.code + '.HK';
  if (stock.market === 'CN') return stock.code + '.' + stock.venue;
  return stock.code + (stock.venue === 'NYSE' ? '.N' : stock.venue === 'AMEX' ? '.A' : '.O');
}
async function query(stock: Instrument, table: 'income' | 'balance' | 'cash', quarterly = false) {
  const family = stock.market === 'CN' ? 'RPT_F10_FINANCE_G' : 'RPT_' + (stock.market === 'HK' ? 'HK' : 'US') + 'F10_FN_';
  const reportName = table === 'cash' && stock.market !== 'CN'
    ? stock.market === 'HK' ? 'RPT_CUSTOM_HKSK_APPFN_CASHFLOW' : 'RPT_USSK_FN_CASHFLOW'
    : family + (table === 'cash' ? 'CASHFLOW' : table.toUpperCase()) + (quarterly ? 'QC' : '');
  const columns = stock.market === 'CN'
    ? ['REPORT_DATE','REPORT_TYPE','REPORT_DATE_NAME','CURRENCY', ...fields.filter(f=>f.statement===table && f.cn).map(f=>f.cn)].join(',')
    : table === 'cash' && stock.market === 'HK' ? 'ALL'
    : 'REPORT_DATE,REPORT,REPORT_TYPE,' + (table==='balance' ? '' : 'START_DATE,') + 'FISCAL_YEAR,ACCOUNT_STANDARD,CURRENCY,STD_ITEM_CODE,ITEM_NAME,AMOUNT,YOY_RATIO';
  const url = 'https://datacenter.eastmoney.com/securities/api/data/v1/get?' + new URLSearchParams({
    reportName, columns, filter:'(SECUCODE="' + financeCode(stock) + '")',
    sortColumns:'REPORT_DATE', sortTypes:'-1', pageSize:stock.market === 'CN' ? '36' : '1200', pageNumber:'1',
  });
  const result = await sourceJson<ProviderResult>(url);
  if (!result.success || !Array.isArray(result.result?.data)) throw Error('FINANCIAL_SOURCE_UNAVAILABLE');
  if (table==='cash' && stock.market==='HK') {
    return result.result.data.flatMap(row=>(row.VALUE_LIST as unknown as Row[] || []).map(value=>({...value,REPORT_DATE:row.REPORT_DATE})));
  }
  return quarterly ? result.result.data.map(row=>({...row,REPORT_TYPE:'单季报'})) : result.result.data;
}
type Normal = {end: string; start: string; label: string; mode: FinancialMode; currency: string; standard: string; values: Record<string,string>};

function periodLabel(stock: Instrument, group: Normal, mode = group.mode) {
  const reported = /^(\d{4})\/(FY|Q[1-469])$/.exec(group.label);
  const year = (stock.market === 'US' || (stock.market === 'HK' && reported) ? 'FY' : '') + (reported?.[1] || group.end.slice(0,4));
  if (mode === 'annual') return year.startsWith('FY') ? year : year+' 年度';
  const spans: Record<string,number> = {Q1:1,Q2:2,Q3:3,Q4:4,Q6:2,Q9:3,FY:4};
  const quarter = reported ? spans[reported[2]] : stock.market === 'CN' ? Math.ceil(Number(group.end.slice(5,7))/3)
    : group.mode !== 'quarterly' ? Math.round((Date.parse(group.end)-Date.parse(group.start))/86400000/91.3) : 0;
  if (quarter < 1 || quarter > 4) return group.end;
  if (mode === 'quarterly') return year+' Q'+quarter;
  return year+' '+['','一季度累计','上半年','前三季','全年累计'][quarter];
}

export function normalizeFinancials(stock: Instrument, income: Row[], balance: Row[], cash: Row[], mainland: MainlandIndicatorRow[] = []) {
  const groups = new Map<string, Normal>();
  const metricLabels = new Map<string, string>();
  for (const [statement, rows] of [['income',income],['balance',balance],['cash',cash]] as const) {
    for (const row of rows) {
      const end = dateOnly(row.REPORT_DATE);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) continue;
      const cn = stock.market === 'CN';
      const currency = reportingCurrency(row.CURRENCY);
      if (!currency) continue;
      const label = String(row.REPORT || row.REPORT_DATE_NAME || end);
      const type = String(row.REPORT_TYPE || '');
      const annual = /年报|年度|FY$/.test(type) || /FY$/.test(label);
      const mode: FinancialMode = annual ? 'annual' : type === '单季报' ? 'quarterly' : 'cumulative';
      const quarterStart = new Date(Date.UTC(Number(end.slice(0,4)), Math.floor((Number(end.slice(5,7))-1)/3)*3, 1)).toISOString().slice(0,10);
      const start = dateOnly(row.START_DATE) || (mode==='quarterly' ? quarterStart : end.slice(0,4) + '-01-01');
      const key = end + ':' + mode;
      const group = groups.get(key) || {end,start,label,mode,currency,standard:String(row.ACCOUNT_STANDARD || '中国会计准则'),values:{}};
      if(group.currency!==currency || group.standard!==String(row.ACCOUNT_STANDARD || '中国会计准则')) throw Error('CONFLICTING_REPORT_BASIS');
      if(statement!=='balance' && group.start!==start) {
        if (!dateOnly(row.START_DATE)) continue;
        throw Error('CONFLICTING_REPORT_BASIS');
      }
      for (const field of fields.filter(f=>f.statement===statement)) {
        if (!cn && field[stock.market === 'HK' ? 'hk' : 'us'] !== row.STD_ITEM_CODE) continue;
        const value = decimal(cn ? row[field.cn] : row.AMOUNT);
        if (value === null) continue;
        if (!cn && row.ITEM_NAME) metricLabels.set(field.id, String(row.ITEM_NAME));
        if (statement !== 'balance') group.values[field.id] = value;
      }
      if (statement !== 'balance') groups.set(key, group);
    }
  }
  // Attach instant balances after all duration groups have been created.
  for (const group of groups.values()) for (const row of balance.filter(r=>dateOnly(r.REPORT_DATE)===group.end&&reportingCurrency(r.CURRENCY)===group.currency &&
    String(r.ACCOUNT_STANDARD || '中国会计准则')===group.standard)) {
    for (const field of fields.filter(f=>f.instant)) {
      if (stock.market!=='CN' && row.STD_ITEM_CODE!==field[stock.market==='HK' ? 'hk' : 'us']) continue;
      const value = decimal(stock.market==='CN' ? row[field.cn] : row.AMOUNT);
      if (value!==null) group.values[field.id]=value;
    }
  }
  const periods: FinancialPeriod[] = [...groups.values()].map(g=>({
    ...g, id:g.end + ':' + g.mode,
    label:periodLabel(stock,g),
    values:Object.fromEntries(Object.entries(g.values).map(([k,value])=>[k,{value,yoy:null,derived:false}])),
  }));
  // Only adjacent cumulative periods of the same fiscal year can be differenced.
  for (const group of [...groups.values()].filter(g=>g.mode!=='quarterly')) {
    const previous = [...groups.values()].find(g=>g.end<group.end && g.currency===group.currency && g.standard===group.standard &&
      g.start===group.start && g.mode!=='quarterly' && Math.round((Date.parse(group.end)-Date.parse(g.end))/86400000)>=70 &&
      Math.round((Date.parse(group.end)-Date.parse(g.end))/86400000)<=110);
    const days = (Date.parse(group.end)-Date.parse(group.start))/86400000;
    if (!previous && days>110) continue;
    const values: FinancialPeriod['values'] = {};
    for (const field of fields) {
      const raw = group.values[field.id];
      if (raw === undefined) continue;
      if (field.instant || !previous) values[field.id] = {value:raw,yoy:null,derived:false};
      else if (!field.perShare && previous.values[field.id] !== undefined)
        values[field.id] = {value:new Decimal(raw).minus(previous.values[field.id]).toString(),yoy:null,derived:true};
    }
    const start=previous ? new Date(Date.parse(previous.end)+86400000).toISOString().slice(0,10) : group.start;
    const existing=periods.find(p=>p.id===group.end+':quarterly');
    if (existing) {
      if (existing.start===start && existing.currency===group.currency && existing.standard===group.standard) {
        existing.values={...values,...existing.values};
      }
      continue;
    }
    periods.push({id:group.end+':quarterly',label:periodLabel(stock,group,'quarterly'),
      end:group.end,start,
      mode:'quarterly',currency:group.currency,standard:group.standard,values});
  }
  for (const period of periods) {
    const prior = periods.find(p=>p.mode===period.mode && p.currency===period.currency && p.standard===period.standard &&
      Number(p.end.slice(0,4))===Number(period.end.slice(0,4))-1 && p.end.slice(5)===period.end.slice(5) &&
      Math.abs((Date.parse(p.end)-Date.parse(p.start))-(Date.parse(period.end)-Date.parse(period.start)))<8*86400000);
    for (const [id, value] of Object.entries(period.values)) {
      const base = prior?.values[id]?.value;
      if (base !== undefined && new Decimal(base).gt(0))
        value.yoy = new Decimal(value.value).minus(base).div(base).mul(100).toFixed(2);
    }
  }
  const metrics = fields.filter(f=>periods.some(p=>p.values[f.id])).map(({cn,us,hk,...f})=>({...f,
    label:stock.market==='CN' ? (f.id==='cash' ? '货币资金' : f.label) : f.highlight ? f.label : metricLabels.get(f.id) || f.label,
    sourceLabel:metricLabels.get(f.id),
  }));
  const indicators = attachIndicators(stock,periods,mainland);
  return {periods:periods.sort((a,b)=>a.end.localeCompare(b.end)), metrics, indicators};
}
async function mainlandDisclosures(stock: Instrument): Promise<MainlandIndicatorRow[]> {
  if (stock.market !== 'CN') return [];
  const params = new URLSearchParams({reportName:'RPT_F10_FINANCE_MAINFINADATA',
    columns:'REPORT_DATE,REPORT_TYPE,CURRENCY,ROEJQ,NET_INTEREST_MARGIN',filter:'(SECUCODE="' + financeCode(stock) + '")',
    sortColumns:'REPORT_DATE',sortTypes:'-1',pageSize:'36',pageNumber:'1'});
  const response = await sourceJson<{success:boolean;result?:{data:MainlandIndicatorRow[]}}>(
    'https://datacenter.eastmoney.com/securities/api/data/v1/get?' + params);
  if (!response.success || !Array.isArray(response.result?.data)) throw Error('INDICATOR_DISCLOSURES_UNAVAILABLE');
  return response.result.data;
}
export async function financials(stock: Instrument) {
  const [income,balance,cash,quarter,disclosures] = await Promise.allSettled([query(stock,'income'),query(stock,'balance'),query(stock,'cash'),
    stock.market==='CN' ? query(stock,'income',true) : Promise.resolve([]),mainlandDisclosures(stock)] as const);
  const rows = (result: PromiseSettledResult<Row[]>) => result.status==='fulfilled' ? result.value : [];
  if (!rows(income).length) throw Error('NO_FINANCIALS');
  const normalized = normalizeFinancials(stock,[...rows(income),...rows(quarter)],rows(balance),rows(cash),
    disclosures.status==='fulfilled'?disclosures.value:[]);
  const source: Material = {title:'财务数据来源',source:'东方财富公开财务数据',url:stock.market==='CN'
    ? 'https://data.eastmoney.com/stockdata/' + stock.code + '.html'
    : 'https://emweb.securities.eastmoney.com/PC_' + (stock.market==='HK' ? 'HK' : 'US') + 'F10/pages/index.html?code=' + financeCode(stock)};
  const issues = [income,balance,cash,quarter].some(r=>r.status==='rejected') ? ['部分报表暂时未取到，可从本期材料查看原文。'] : [];
  if (disclosures.status === 'rejected') issues.push('本期披露指标暂时未取到，可从财报原文核对加权 ROE。');
  return {...normalized, source, issues};
}
