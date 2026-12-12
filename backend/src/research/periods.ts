import type {FinancialPeriod, MetricComparison} from './types';

const day = 86_400_000;
const duration = (p:FinancialPeriod) => Date.parse(p.end)-Date.parse(p.start);
export const periodReference = ({id,label,start,end,mode}:FinancialPeriod) => ({id,label,start,end,mode});

// A 52/53-week fiscal year can end on a different day. Require both the duration
// and the reported fiscal slot when available; ambiguous candidates stay missing.
export function priorPeriod(period:FinancialPeriod, periods:FinancialPeriod[]) {
  const expected=new Date(period.end);
  expected.setUTCFullYear(expected.getUTCFullYear()-1);
  const candidates=periods.filter(p=>p.mode===period.mode && p.currency===period.currency && p.standard===period.standard &&
    Math.abs(Date.parse(p.end)-expected.getTime())<=8*day && Math.abs(duration(p)-duration(period))<=8*day &&
    (p.fiscalYear==null || period.fiscalYear==null || p.fiscalYear===period.fiscalYear-1) &&
    (p.fiscalQuarter==null || period.fiscalQuarter==null || p.fiscalQuarter===period.fiscalQuarter));
  return candidates.length===1 ? candidates[0] : undefined;
}
export function comparison(prior:FinancialPeriod|undefined, value:string|null|undefined, reason?:string):MetricComparison {
  return {period:prior ? periodReference(prior) : null,value:value??null,comparable:value!=null && !reason,
    ...(reason ? {reason} : value==null ? {reason:prior?'上年同期未收录这一指标的原值':'缺少同币种、同准则、同长度的上年可比期'} : {})};
}

// Four slots, including missing periods; a missing quarter must not silently
// pull an older fifth quarter into the comparison window.
export function statementWindow(anchor:FinancialPeriod,periods:FinancialPeriod[]):FinancialPeriod[] {
  return [3,2,1,0].map(offset=>{
    const end=new Date(anchor.end+'T00:00:00Z'),start=new Date(anchor.start+'T00:00:00Z');
    const shift=(d:Date)=>{
      const day=d.getUTCDate();d.setUTCDate(1);
      if(anchor.mode==='quarterly')d.setUTCMonth(d.getUTCMonth()-3*offset);else d.setUTCFullYear(d.getUTCFullYear()-offset);
      d.setUTCDate(Math.min(day,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()));
      return d.toISOString().slice(0,10);
    };
    const expectedEnd=shift(end),expectedStart=shift(start),slot=anchor.fiscalYear!=null&&anchor.fiscalQuarter!=null?
      anchor.fiscalYear*4+anchor.fiscalQuarter-1-(anchor.mode==='quarterly'?offset:4*offset):null;
    const candidates=periods.filter(p=>p.mode===anchor.mode&&p.currency===anchor.currency&&p.standard===anchor.standard&&
      Math.abs(duration(p)-duration(anchor))<=8*day && (slot!==null&&p.fiscalYear!=null&&p.fiscalQuarter!=null?
        p.fiscalYear*4+p.fiscalQuarter-1===slot:Math.abs(Date.parse(p.end)-Date.parse(expectedEnd))<=8*day));
    if(candidates.length===1)return candidates[0];
    const fy=slot!==null?Math.floor(slot/4):Number(expectedEnd.slice(0,4)),q=slot!==null?slot%4+1:Math.ceil(Number(expectedEnd.slice(5,7))/3);
    return {...anchor,id:expectedEnd+':'+anchor.mode,start:expectedStart,end:expectedEnd,values:{},indicatorValues:{},
      label:anchor.mode==='quarterly'?(anchor.label.startsWith('FY')?'FY':'')+fy+' Q'+q:anchor.label.replace(/\d{4}/,String(fy)),
      missingValues:{'*':'这一期间尚未收录同口径科目'}};
  });
}
