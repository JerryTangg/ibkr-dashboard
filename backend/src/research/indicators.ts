import Decimal from 'decimal.js';
import type {Instrument} from '../watchlist/types';
import type {FinancialIndicator, FinancialPeriod, IndicatorReading} from './types';
import {comparison, priorPeriod} from './periods';

export type MainlandIndicatorRow = {
  REPORT_DATE: string; CURRENCY: string; REPORT_TYPE: string;
  ROEJQ: number | null; NET_INTEREST_MARGIN: number | null;
};
type Input = Decimal | undefined;
const day = 86_400_000;
const profit = 'profitability';
const definitions: FinancialIndicator[] = [
  {id:'grossMargin', group:profit, label:'毛利率', unit:'percent', formula:'同一期合并毛利 ÷ 营业收入。'},
  {id:'roe', group:profit, label:'净资产收益率 ROE', unit:'percent', formula:'归母净利润 ÷ 期初、期末归母股东权益的平均值。按所选期间计算，单季不年化。'},
  {id:'weightedRoe', group:profit, label:'加权平均 ROE', unit:'percent', formula:'公司披露的加权平均净资产收益率。'},
  {id:'operatingMargin', group:profit, label:'营业利润率', unit:'percent', formula:'同一期营业利润 ÷ 营业收入。'},
  {id:'netMargin', group:profit, label:'净利率', unit:'percent', formula:'同一期合并净利润 ÷ 营业收入，包含少数股东损益。'},
  {id:'roa', group:profit, label:'总资产收益率 ROA', unit:'percent', formula:'合并净利润 ÷ 期初、期末总资产的平均值。按所选期间计算。'},
  {id:'netInterestMargin', group:profit, label:'净息差', unit:'percent', formula:'取对应报告期披露的净息差。'},
  {id:'revenueGrowth', group:'growth', label:'营收同比增速', unit:'percent', formula:'本期与上年同口径营业收入之差 ÷ 上年同期营业收入。'},
  {id:'profitGrowth', group:'growth', label:'归母净利润同比增速', unit:'percent', formula:'本期与上年同口径归母净利润之差 ÷ 上年同期归母净利润。'},
  {id:'epsGrowth', group:'growth', label:'稀释每股收益同比增速', unit:'percent', formula:'本期与上年同口径稀释每股收益之差 ÷ 上年同期稀释每股收益。'},
  {id:'operatingCash', group:'cash', label:'经营现金流', unit:'amount', formula:'经营活动产生的现金流量净额，使用报告币种。'},
  {id:'freeCash', group:'cash', label:'自由现金流', unit:'amount', formula:'经营现金流减购建固定资产的现金支出。'},
  {id:'investingCash', group:'cash', label:'投资现金流', unit:'amount', formula:'投资活动产生的现金流量净额，使用报告币种。'},
  {id:'financingCash', group:'cash', label:'筹资现金流', unit:'amount', formula:'筹资活动产生的现金流量净额，使用报告币种。'},
  {id:'assetTurnover', group:'operations', label:'总资产周转率', unit:'turns', formula:'营业收入 ÷ 期初、期末总资产的平均值。按所选期间计算。'},
  {id:'debtRatio', group:'solvency', label:'资产负债率', unit:'percent', formula:'期末总负债 ÷ 期末总资产。'},
  {id:'currentRatio', group:'solvency', label:'流动比率', unit:'times', formula:'期末流动资产 ÷ 期末流动负债。'},
];

function amount(period: FinancialPeriod | undefined, field: string): Input {
  const raw = period?.values[field]?.value;
  return raw == null ? undefined : new Decimal(raw);
}
function read(value: Input, reason = '缺少本期对应财报科目'): IndicatorReading {
  return value === undefined ? {value:null, change:null, reason} : {value:value.toString(), change:null};
}
function ratio(n: Input, d: Input, factor = 100, missing = '缺少同口径分子或分母') {
  if (n === undefined || d === undefined) return read(undefined, missing);
  return d.lte(0) ? read(undefined,'分母为零或负数，此比率不适用') : read(n.div(d).mul(factor));
}
function average(open: Input, close: Input): Input {
  return open === undefined || close === undefined ? undefined : open.plus(close).div(2);
}
function growth(current: Input, prior: Input) {
  if (current === undefined || prior === undefined) return read(undefined,'缺少上年同期可比数据');
  return ratio(current.minus(prior),prior);
}
function periodValues(stock: Instrument, p: FinancialPeriod, opening: FinancialPeriod | undefined,
  prior: FinancialPeriod | undefined, disclosed: MainlandIndicatorRow | undefined, bank:boolean) {
  const revenue = amount(p,'revenue'), cost = amount(p,'cost');
  const gross = amount(p,'gross') ?? (stock.market === 'CN' && !bank && revenue && cost ? revenue.minus(cost) : undefined);
  const openEquity = amount(opening,'parentEquity'), endEquity = amount(p,'parentEquity');
  const assets = amount(p,'assets'), avgAssets = average(amount(opening,'assets'),assets);
  const cfo = amount(p,'operatingCash'), capex = amount(p,'capex');
  const capexPaid = stock.market === 'CN' ? capex : capex?.negated();
  const roe = openEquity?.lte(0) || endEquity?.lte(0) ? read(undefined,'期初或期末归母权益为零或负数')
    : ratio(amount(p,'parent'),average(openEquity,endEquity),100,'缺少归母净利润或同口径期初、期末归母权益');
  // The mainland summary contains YTD/annual releases. Only Q1 is also a single quarter.
  const fitsDisclosure = disclosed && (p.mode === 'annual' ? disclosed.REPORT_TYPE === '年报' :
    p.mode === 'quarterly' ? disclosed.REPORT_TYPE === '一季报' : disclosed.REPORT_TYPE !== '年报');
  const original = (v: number | null | undefined) => fitsDisclosure && typeof v === 'number' && Number.isFinite(v)
    ? read(new Decimal(v)) : read(undefined,'此期间暂缺对应的披露值');
  const values: Record<string, IndicatorReading> = {
    grossMargin: bank ? read(undefined,'银行按净息差分析，此项不适用') : ratio(gross,revenue),
    roe, operatingMargin:ratio(amount(p,'operating'),revenue), netMargin:ratio(amount(p,'profit'),revenue),
    roa:ratio(amount(p,'profit'),avgAssets,100,'缺少净利润或同口径期初、期末资产'),
    revenueGrowth:growth(revenue,amount(prior,'revenue')),
    profitGrowth:growth(amount(p,'parent'),amount(prior,'parent')),
    epsGrowth:growth(amount(p,'eps'),amount(prior,'eps')),
    operatingCash:read(cfo), investingCash:read(amount(p,'investingCash')), financingCash:read(amount(p,'financingCash')),
    freeCash:read(cfo && capexPaid?.gte(0) ? cfo.minus(capexPaid) : undefined,'缺少同期间经营现金流或可确认的购建资产支出'),
    assetTurnover:ratio(revenue,avgAssets,1,'缺少营业收入或同口径期初、期末资产'),
    debtRatio:ratio(amount(p,'liabilities'),assets), currentRatio:ratio(amount(p,'currentAssets'),amount(p,'currentLiabilities'),1),
  };
  if (stock.market === 'CN') values.weightedRoe = {...original(disclosed?.ROEJQ),
    ...(!fitsDisclosure ? {reason:p.mode==='quarterly'?'当前数据源尚未收录本季加权 ROE':'当前数据源尚未收录本期加权 ROE'} : {})};
  if (bank) values.netInterestMargin = original(disclosed?.NET_INTEREST_MARGIN);
  const operands: Record<string, [string, Input][]> = {
    grossMargin:[['毛利',gross],['营业收入',revenue]],
    operatingMargin:[['营业利润',amount(p,'operating')],['营业收入',revenue]],
    netMargin:[['合并净利润',amount(p,'profit')],['营业收入',revenue]],
    roe:[['归母净利润',amount(p,'parent')],['期初归母权益',openEquity],['期末归母权益',endEquity]],
    roa:[['合并净利润',amount(p,'profit')],['期初总资产',amount(opening,'assets')],['期末总资产',assets]],
  };
  for (const [key, items] of Object.entries(operands)) {
    if (values[key].value !== null) values[key].inputs = items.flatMap(([label,v])=>v ? [{label,value:v.toString()}] : []);
  }
  return values;
}

export function attachIndicators(stock: Instrument, periods: FinancialPeriod[], mainland: MainlandIndicatorRow[]) {
  const byEnd = new Map(periods.map(p=>[[p.end,p.currency,p.standard].join('|'),p]));
  const releases = new Map(mainland.map(row=>[[row.REPORT_DATE.slice(0,10),row.CURRENCY].join('|'),row]));
  const previous = new Map(periods.map(p=>[p.id,priorPeriod(p,periods)]));
  const bank = stock.market==='CN' && mainland.some(r=>r.NET_INTEREST_MARGIN != null);
  for (const period of periods) {
    const before = new Date(Date.parse(period.start) - day).toISOString().slice(0,10);
    const opening = byEnd.get([before,period.currency,period.standard].join('|'));
    period.indicatorValues = periodValues(stock,period,opening,previous.get(period.id),releases.get([period.end,period.currency].join('|')),bank);
  }
  const indicators = definitions.filter(m=>m.id === 'weightedRoe' ? stock.market === 'CN' :
    m.id === 'grossMargin' ? !bank : m.id !== 'netInterestMargin' || bank)
    .map(m=>m.id === 'freeCash' && stock.market === 'CN' ? {...m,formula:'经营现金流减购建固定资产、无形资产和其他长期资产支付的现金。'} : m);
  attachComparisons(periods,indicators);
  return indicators;
}

export function attachComparisons(periods:FinancialPeriod[], indicators:FinancialIndicator[]) {
  for (const period of periods) {
    const prior = priorPeriod(period,periods);
    for (const metric of indicators) {
      const current = period.indicatorValues?.[metric.id], base = prior?.indicatorValues?.[metric.id]?.value;
      if (!current) continue;
      current.change=null;
      current.comparison=comparison(prior,base,current.value==null?'本期数值尚未收录，无法计算同比':
        metric.unit==='amount' && base!=null && new Decimal(base).lte(0)?'上年同期基数为零或负数，同比增速不适用':undefined);
      const baseSource=prior?.indicatorValues?.[metric.id]?.source;
      if (baseSource) current.comparison.source=baseSource;
      const comparisonNote=current.comparisonNote||current.source?.comparisonNote;
      if(metric.id==='weightedRoe' && comparisonNote) {
        current.comparison={...current.comparison,comparable:false,reason:comparisonNote};
      }
      if (!current.comparison.comparable || current.value==null || base==null) continue;
      const difference = new Decimal(current.value).minus(base);
      current.change = metric.unit === 'amount'
        ? new Decimal(base).gt(0) ? difference.div(base).mul(100).toFixed(2) : null
        : difference.toFixed(2);
    }
  }
}
