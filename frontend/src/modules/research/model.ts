import Decimal from 'decimal.js';
import type {FinancialMetric, FinancialMode, FinancialPeriod, IndicatorGroup, IndicatorUnit, Statement} from '@backend/research/types';

export const statementNames: Record<Statement,string> = {highlights:'财务指标',income:'利润表',balance:'资产负债表',cash:'现金流量表'};
export const indicatorGroups: Record<IndicatorGroup,string> = {profitability:'盈利能力',growth:'成长',cash:'现金流',operations:'运营',solvency:'偿债'};
export const modeNames: Record<FinancialMode,string> = {quarterly:'单季',cumulative:'累计',annual:'年度'};
export const currencyNames: Record<string,string> = {CNY:'人民币',USD:'美元',HKD:'港币',JPY:'日元',EUR:'欧元',GBP:'英镑'};
export type Selection = {tab:'financials'|'calls';mode:FinancialMode;end:string;selected:string;statement:Statement;metric:string;indicator:string};
export function initialSelection(): Selection {
  const q=new URLSearchParams(window.location.search);
  const mode=q.get('mode'), statement=q.get('statement'), metric=q.get('metric')||'revenue';
  const oldIncomeLink=statement==='highlights' && !q.has('indicator') && ['revenue','operating','parent','eps'].includes(q.get('metric')||'');
  return {tab:q.get('tab')==='calls'?'calls':'financials',mode:mode==='annual'||mode==='cumulative'?mode:'quarterly',
    end:q.get('through')||'',selected:q.get('period')||'',statement:oldIncomeLink?'income':statement && Object.hasOwn(statementNames,statement)?statement as Statement:'highlights',
    metric,indicator:q.get('indicator')||'grossMargin'};
}
export function saveSelection(value: Selection) {
  const q=new URLSearchParams({tab:value.tab,mode:value.mode,through:value.end,period:value.selected,statement:value.statement,metric:value.metric,indicator:value.indicator});
  window.history.replaceState(window.history.state,'',window.location.pathname+'?'+q);
}
export function comparable(periods: FinancialPeriod[], mode: FinancialMode, end: string) {
  const available=periods.filter(p=>p.mode===mode);
  const anchor=available.find(p=>p.end===end)||available.at(-1);
  if (!anchor) return [];
  const length=(p:FinancialPeriod)=>Date.parse(p.end)-Date.parse(p.start);
  return available.filter(p=>p.end<=anchor.end && p.currency===anchor.currency && p.standard===anchor.standard &&
    Math.abs(length(p)-length(anchor))<=8*86400000).slice(-4);
}
export function formatValue(raw: string, metric: FinancialMetric, currency: string) {
  const divisor=currency==='USD'?1e9:1e8;
  const value=new Decimal(raw);
  return metric.perShare ? value.toNumber().toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:3})
    : value.div(divisor).toNumber().toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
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
