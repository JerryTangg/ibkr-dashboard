// Loopback preview only. All figures, dates, speakers and statements below are fictional.
import type {
  DisclosedIndicators, FinancialIndicator, FinancialMetric, FinancialMode, FinancialPeriod,
  Material, PeriodMaterials, PeriodReference, Research, RevenueSegments,
} from '../../backend/src/research/types';
import type {WatchItem} from '../../backend/src/watchlist/types';
import {identity} from './market';

const checkedAt = '2026-12-11T21:00:00.000Z';
const standard = '模拟口径';
const sample = {checkedAt, stale: false, issues: []};
const metrics: FinancialMetric[] = [
  {id:'revenue', label:'营业收入', statement:'income'},
  {id:'gross', label:'毛利润', statement:'income'},
  {id:'operating', label:'营业利润', statement:'income'},
  {id:'net', label:'净利润', statement:'income'},
  {id:'assets', label:'总资产', statement:'balance', instant:true},
  {id:'liabilities', label:'总负债', statement:'balance', instant:true},
  {id:'equity', label:'股东权益', statement:'balance', instant:true},
  {id:'operatingCash', label:'经营现金流净额', statement:'cash'},
  {id:'investment', label:'投资现金流净额', statement:'cash'},
  {id:'financing', label:'筹资现金流净额', statement:'cash'},
];
const indicators: FinancialIndicator[] = [
  {id:'grossMargin',label:'毛利率',group:'profitability',unit:'percent',formula:'毛利润 ÷ 营业收入'},
  {id:'operatingMargin',label:'营业利润率',group:'profitability',unit:'percent',formula:'营业利润 ÷ 营业收入'},
  {id:'netMargin',label:'净利率',group:'profitability',unit:'percent',formula:'净利润 ÷ 营业收入'},
  {id:'growth',label:'营收增长率',group:'growth',unit:'percent',formula:'营业收入 ÷ 上年同期收入 − 1'},
  {id:'cashMargin',label:'经营现金流率',group:'cash',unit:'percent',formula:'经营现金流净额 ÷ 营业收入'},
  {id:'debtRatio',label:'资产负债率',group:'solvency',unit:'percent',formula:'总负债 ÷ 总资产'},
];

function period(year:number, quarter:number, mode:FinancialMode): PeriodReference {
  const end = year + ['-03-31','-06-30','-09-30','-12-31'][quarter-1];
  const start = year + (mode==='quarterly' ? ['-01-01','-04-01','-07-01','-10-01'][quarter-1] : '-01-01');
  const label = year + (mode==='annual'?' 年度':' Q'+quarter+(mode==='cumulative'?' 累计':''));
  return {id:end+':'+mode, label, start, end, mode};
}

// Deterministic illustrative amounts. Calendar-year quarters use a fixed seasonal pattern.
function figures(year:number, quarter:number, mode:FinancialMode) {
  const offset = year-2022;
  const flows = {revenue:0, gross:0, operating:0, net:0, operatingCash:0, investment:0, financing:0};
  for (let i = mode==='quarterly' ? quarter-1 : 0; i<quarter; i++) {
    const sales = (320 + offset*25 + [32,0,18,72][i])*100_000_000;
    flows.revenue += sales;
    flows.gross += sales*(400 + offset*5 + [6,-12,18,8][i])/1000;
    flows.operating += sales*(260 + offset*3 + [10,-8,6,0][i])/1000;
    flows.net += sales*(218 - offset*2 + [4,-6,3,6][i])/1000;
    flows.operatingCash += sales*(240 + offset*6 + [8,4,-10,12][i])/1000;
    flows.investment -= sales*9/100;
    flows.financing -= sales*12/100;
  }
  const assets = (1400+offset*80+quarter*23)*100_000_000;
  const liabilities = assets*(62-offset)/100;
  return {...flows,assets,liabilities,equity:assets-liabilities};
}

const growth = (now:number, before:number) => (now/before-1)*100;
function ratios(f:ReturnType<typeof figures>, priorRevenue:number) {
  return {grossMargin:f.gross/f.revenue*100, operatingMargin:f.operating/f.revenue*100, netMargin:f.net/f.revenue*100,
    growth:growth(f.revenue,priorRevenue), cashMargin:f.operatingCash/f.revenue*100, debtRatio:f.liabilities/f.assets*100};
}
function makePeriod(currency:string, year:number, quarter:number, mode:FinancialMode): FinancialPeriod {
  const now = figures(year,quarter,mode), prior = figures(year-1,quarter,mode);
  const previous = period(year-1,quarter,mode);
  const current = ratios(now,prior.revenue), before = ratios(prior,figures(year-2,quarter,mode).revenue);
  const values: FinancialPeriod['values'] = {};
  for (const key of Object.keys(now) as (keyof typeof now)[]) {
    const comparable = prior[key]>0;
    values[key] = {value:String(now[key]),derived:false,yoy:comparable?growth(now[key],prior[key]).toFixed(2):null,
      comparison:{period:previous,value:String(prior[key]),comparable}};
  }
  const indicatorValues: NonNullable<FinancialPeriod['indicatorValues']> = {};
  for (const key of Object.keys(current) as (keyof typeof current)[]) {
    indicatorValues[key] = {value:current[key].toFixed(2),change:(current[key]-before[key]).toFixed(2),
      comparison:{period:previous,value:before[key].toFixed(2),comparable:true}};
  }
  return {...period(year,quarter,mode), currency, standard, values, indicatorValues};
}

function documentFor(stock: WatchItem, selected:FinancialPeriod): Material {
  const url = '/api/v1/research/'+encodeURIComponent(stock.id)+'/preview-document?period='+encodeURIComponent(selected.id);
  return {title:'模拟财报与会议纪要',source:'本机合成示例',format:'文本',url};
}

const excerpt = 'This is a fictional example for testing the financial dashboard. The product and service figures shown here are simulated.';
function segments(stock:WatchItem, p:FinancialPeriod): RevenueSegments {
  const revenue = p.values.revenue;
  const base = revenue.comparison!;
  const rows = [['product','产品',64,68],['service','服务',36,32]] as const;
  return {...sample,listingId:stock.id,period:{id:p.id,label:p.label,start:p.start,end:p.end,mode:p.mode},
    currency:p.currency,standard,status:'ready',dimension:'业务',coverage:'complete',sources:[],
    denominator:{label:'营业收入',value:revenue.value,priorValue:base.value,yoy:revenue.yoy,priorPeriod:base.period},
    note:'模拟分项按当期营业收入计算占比。',
    rows:rows.map(([id,label,share,priorShare])=>{
      const value = Number(revenue.value)*share/100, previous = Number(base.value)*priorShare/100;
      return {id,label,originalLabel:label+'（模拟）',value:String(value),priorValue:String(previous),share:String(share),
        yoy:growth(value,previous).toFixed(2),shareBasis:'calculated',yoyBasis:'calculated',sources:[]};
    })};
}

export function research(stock:WatchItem, resource?:string, id?:string|null):
  Research | DisclosedIndicators | PeriodMaterials | RevenueSegments | string | undefined {
  const periods: FinancialPeriod[] = [];
  for (let year=2022; year<=2026; year++) {
    for (let quarter=1; quarter<=(year===2026?3:4); quarter++) {
      if (year>=2025) periods.push(makePeriod(stock.currency,year,quarter,'quarterly'));
      if (quarter===3) periods.push(makePeriod(stock.currency,year,quarter,'cumulative'));
      if (quarter===4) periods.push(makePeriod(stock.currency,year,quarter,'annual'));
    }
  }
  const selected = resource ? periods.find(p=>p.id===id) : periods.at(-1);
  if (!selected) return;
  const doc = documentFor(stock,selected);
  switch (resource) {
    case undefined:
    case 'statements':
      return {...sample, instrument:{...identity(stock),name:stock.name+' · 模拟'}, periods, metrics, indicators,
        source:doc, directories:[]};
    case 'disclosed-indicators':
      return {...sample,periods:[]};
    case 'segments':
      return segments(stock,selected);
    case 'materials':
      return {...sample,end:selected.end,reports:[doc],meetings:[{
        title:selected.label+' · 业绩交流示例',kind:'模拟电话会',materials:[doc],
        date:new Date(Date.parse(selected.end)+28*86400000).toISOString().slice(0,10),
        excerpt:{speaker:'模拟发言人',text:excerpt,url:doc.url},
        questions:[{speaker:'分析师甲',firm:'模拟研究组'},{speaker:'分析师乙',firm:'模拟研究组'}],
      }]};
    case 'preview-document':
      return ['本机模拟资料 · 全部数字与发言均为虚构示例',stock.name+' · '+selected.label+' · '+stock.currency,
        selected.start+' 至 '+selected.end,'',...metrics.map(m=>m.label+'  '+selected.values[m.id].value),
        ...segments(stock,selected).rows.map(r=>r.label+'收入  '+r.value),
        '','模拟发言人',excerpt,'','分析师甲 · 产品收入如何分组？','按产品和服务分为两类。','分析师乙 · 占比分母是什么？','当期营业收入。'].join('\n');
  }
}
