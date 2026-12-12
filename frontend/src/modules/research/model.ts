import Decimal from 'decimal.js';
import type {FinancialMetric, FinancialMode, FinancialPeriod, IndicatorGroup, IndicatorUnit, Statement} from '@backend/research/types';

export const statementNames: Record<Statement,string> = {highlights:'财务指标',income:'利润表',balance:'资产负债表',cash:'现金流量表'};
export const indicatorGroups: Record<IndicatorGroup,string> = {profitability:'盈利能力',growth:'成长',cash:'现金流',operations:'运营',solvency:'偿债'};
export const modeNames: Record<FinancialMode,string> = {quarterly:'单季',cumulative:'累计',annual:'年度'};
export const currencyNames: Record<string,string> = {CNY:'人民币',USD:'美元',HKD:'港币',JPY:'日元',EUR:'欧元',GBP:'英镑'};
export type Selection = {tab:'financials'|'calls';mode:FinancialMode;end:string;selected:string;observed:string;statement:Statement;metric:string;indicator:string;detail:boolean;
  line?:string;segments?:boolean;segmentPeriod?:string};
export type ChangeSelection=(next:Partial<Selection>,history?:'push'|'replace')=>void;
export function initialSelection(): Selection {
  const q=new URLSearchParams(window.location.search);
  const mode=q.get('mode'), statement=q.get('statement'), metric=q.get('metric')||'revenue';
  const oldIncomeLink=statement==='highlights' && !q.has('indicator') && ['revenue','operating','parent','eps'].includes(q.get('metric')||'');
  return {tab:q.get('tab')==='calls'?'calls':'financials',mode:mode==='annual'||mode==='cumulative'?mode:'quarterly',
    end:q.get('through')||'',selected:q.get('period')||'',observed:q.get('observe')||q.get('period')||q.get('through')||'',detail:q.get('view')==='detail',
    statement:oldIncomeLink?'income':statement && Object.hasOwn(statementNames,statement)?statement as Statement:'highlights',
    metric,indicator:q.get('indicator')||'grossMargin',line:q.get('line')||undefined,segments:q.get('view')==='segments',segmentPeriod:q.get('segmentsPeriod')||undefined};
}
export function saveSelection(value: Selection,history:'push'|'replace'='replace') {
  const q=new URLSearchParams({tab:value.tab,mode:value.mode,through:value.end,period:value.selected,observe:value.observed,statement:value.statement,metric:value.metric,indicator:value.indicator});
  if(value.detail)q.set('view','detail');
  if(value.line)q.set('line',value.line);
  if(value.segments)q.set('view','segments');
  if(value.segmentPeriod)q.set('segmentsPeriod',value.segmentPeriod);
  const state={...window.history.state,...(history==='push'?{researchDepth:(window.history.state?.researchDepth||0)+1}:{})};
  window.history[history==='push'?'pushState':'replaceState'](state,'',window.location.pathname+'?'+q);
}
export function comparable(periods: FinancialPeriod[], mode: FinancialMode, end: string) {
  const available=periods.filter(p=>p.mode===mode);
  const anchor=available.find(p=>p.end===end);
  if (!anchor) return [];
  const length=(p:FinancialPeriod)=>Date.parse(p.end)-Date.parse(p.start);
  return available.filter(p=>p.end<=anchor.end && p.currency===anchor.currency && p.standard===anchor.standard &&
    Math.abs(length(p)-length(anchor))<=8*86400000).slice(-4);
}
export function modeSelection(periods:FinancialPeriod[], selection:Selection, mode:FinancialMode):Partial<Selection> {
  const observed=selection.observed||selection.selected;
  const target=periods.filter(p=>p.mode===mode && p.end<=observed).at(-1);
  return {mode,observed,end:target?.end||'',selected:target?.end||''};
}
export function resolveSelection(periods:FinancialPeriod[], selection:Selection, explicitMode:boolean):Selection {
  const latest=periods.at(-1);
  const requested=periods.some(p=>p.mode===selection.mode && (explicitMode || p.end===latest?.end));
  const mode=requested ? selection.mode : latest?.mode||'quarterly';
  const observed=selection.observed||latest?.end||'';
  const available=periods.filter(p=>p.mode===mode && p.end<=observed);
  const selected=available.find(p=>p.end===selection.selected)?.end||available.at(-1)?.end||'';
  const end=periods.some(p=>p.mode===mode && p.end===selection.end && p.end>=selected)?selection.end:selected;
  return {...selection,mode,observed,end,selected};
}
export const trendName = (mode:FinancialMode) => mode==='quarterly'?'最近四个单季':mode==='annual'?'最近四个财年':'最近四个同长度累计期（跨年度）';
export function formatValue(raw: string, metric: FinancialMetric, currency: string) {
  const divisor=currency==='USD'?1e9:1e8;
  const value=new Decimal(raw);
  return metric.perShare ? value.toNumber().toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:3})
    : value.div(divisor).toNumber().toLocaleString('zh-CN',{minimumFractionDigits:currency==='USD'?3:2,maximumFractionDigits:currency==='USD'?3:2});
}
export const amountUnit = (currency: string) => currency==='USD'?'十亿'+(currencyNames[currency]||currency):'亿'+(currencyNames[currency]||currency);
const twoDecimals = new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
export function indicatorNumber(raw:string, unit:IndicatorUnit, currency:string) {
  return unit==='amount' ? new Decimal(raw).div(currency==='USD'?1e9:1e8).toNumber() : Number(raw);
}
export function formatIndicator(raw:string, unit:IndicatorUnit, currency:string) {
  return twoDecimals.format(indicatorNumber(raw,unit,currency)) + ({percent:'%',times:' 倍',turns:' 次',amount:''}[unit]);
}
export function formatChange(raw:string, unit:IndicatorUnit) {
  const value=Number(raw);
  return (value>0?'+':value<0?'−':'')+twoDecimals.format(Math.abs(value))+({percent:' 个百分点',times:' 倍',turns:' 次',amount:'%'}[unit]);
}
export function periodRange(period: FinancialPeriod) {
  return period.start.replaceAll('-','.')+' – '+period.end.replaceAll('-','.');
}
