import Decimal from 'decimal.js';
import type {FinancialPeriod, Research, RevenueSegments} from './types';
import {canonicalStandard, growth, type IssuerDocument} from './report-evidence';
import {comparison, priorPeriod, statementWindow} from './periods';
import {attachIndicators} from './indicators';

export function mergeIssuerStatements(research:Research,documents:IssuerDocument[],selected:FinancialPeriod):Research {
  const next=structuredClone(research),stock=next.instrument;
  const issuerIssue=(s:string)=>s.startsWith('公告核验：')||s.startsWith('本次公告核验失败')||s.startsWith('公司公告目录暂时');
  for(const document of documents)for(const cell of document.cells) {
    let p=next.periods.find(p=>p.id===cell.period.id);
    if(p&&(p.currency!==cell.period.currency||canonicalStandard(p.standard)!==cell.period.standard||
      (!['balance'].includes(cell.source.statement)&&p.start!==cell.period.start)))continue;
    if(!p){p={...cell.period,values:{}};next.periods.push(p);}
    const old=p.values[cell.metric];
    if(old?.sources?.some(s=>s.documentHash===cell.source.documentHash)&&old.value===cell.value)continue;
    p.values[cell.metric]={value:cell.value,yoy:null,derived:false,sources:[cell.source]};
    p.reports=[...new Map([...(p.reports||[]),{title:cell.source.title,url:cell.source.url.split('#')[0],source:cell.source.source,published:cell.source.published}].map(r=>[r.url,r])).values()];
    const metric=next.metrics.find(m=>m.id===cell.metric);
    if(metric)metric.sourceLabel=cell.source.row;
    if(metric&&stock.market==='HK'&&cell.metric==='cost')metric.label='收入成本';
    if(metric&&stock.market==='HK'&&cell.metric==='profit')metric.label='期内盈利';
    if(metric&&stock.market==='HK'&&cell.metric==='selling')metric.label='销售及市场推广开支';
    if(metric&&stock.market==='HK'&&cell.metric==='administration')metric.label='一般及行政开支';
  }
  next.periods.sort((a,b)=>a.end.localeCompare(b.end));
  for(const p of next.periods)for(const [id,value] of Object.entries(p.values)) {
    const basePeriod=priorPeriod(p,next.periods),base=basePeriod?.values[id];
    value.yoy=growth(value.value,base?.value??null);
    value.comparison={...comparison(basePeriod,base?.value,base&&new Decimal(base.value).lte(0)?'上年同期基数为零或负数，同比增幅不适用':value.comparisonNote),financialSources:base?.sources,reports:basePeriod?.reports};
  }
  const disclosed=new Map(next.periods.map(p=>[p.id,p.indicatorValues?.weightedRoe]));
  next.indicators=attachIndicators(stock,next.periods,[]);
  for(const p of next.periods){const old=disclosed.get(p.id);if(old&&p.indicatorValues)p.indicatorValues.weightedRoe=old;}
  next.issues=[...new Set([...next.issues.filter(s=>!issuerIssue(s)),...documents.flatMap(d=>d.issues)])];
  next.stale=(next.stale&&research.issues.some(s=>!issuerIssue(s)))||documents.some(d=>d.stale);
  const anchor=next.periods.find(p=>p.id===selected.id)||selected;
  next.statementHistory={...next.statementHistory,[anchor.id]:statementWindow(anchor,next.periods)};
  return next;
}

export function compareSegments(current:RevenueSegments,base:RevenueSegments|undefined):RevenueSegments {
  const next=structuredClone(current);
  if(!base||base.dimension!==next.dimension||base.currency!==next.currency||base.standard!==next.standard||base.period.mode!==next.period.mode||
    base.denominator.label!==next.denominator.label||Math.abs(Date.parse(base.period.end)-Date.parse((Number(next.period.end.slice(0,4))-1)+next.period.end.slice(4)))>8*86400000||
    Math.abs((Date.parse(base.period.end)-Date.parse(base.period.start))-(Date.parse(next.period.end)-Date.parse(next.period.start)))>8*86400000||
    next.issues.length||base.issues.length) {
    next.rows.forEach(r=>r.reason='上年同口径原数尚未核实，或分部已重列');return next;
  }
  next.denominator.priorPeriod=base.period;next.denominator.priorValue=base.denominator.value;
  next.denominator.yoy=next.denominator.value?growth(next.denominator.value,base.denominator.value):null;
  for(const row of next.rows) {
    const matches=base.rows.filter(r=>r.originalLabel===row.originalLabel);
    if(matches.length!==1){row.reason='可比分项尚未核实或分类已变更';continue;}
    const old=matches[0];row.priorValue=old.value;row.yoy=growth(row.value,old.value);row.sources.push(...old.sources);
    if(new Decimal(old.value).lte(0))row.reason='上年同期基数为零或负数，同比增幅不适用';
  }
  next.sources.push(...base.sources);return next;
}
