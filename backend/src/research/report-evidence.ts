import Decimal from 'decimal.js';
import type {Instrument} from '../watchlist/types';
import type {FinancialEvidence, FinancialPeriod, Material, RevenueSegments} from './types';
import type {PdfPage, PdfText} from './official-roe';
import {periodReference} from './periods';

export const statementVersion='issuer-statements-1';
export const compact=(s:string)=>s.replace(/\s/g,'').replaceAll('（','(').replaceAll('）',')').replaceAll('−','-');
export const canonicalStandard=(s:string)=>/国际|國際|IFRS/i.test(s)?'国际财务报告准则':/美国|美國|US.?GAAP/i.test(s)?'美国通用会计准则':s;
export function rawNumber(raw:string):string|null {
  const s=compact(raw).replaceAll(',','').replaceAll('$','');
  if(!/^(?:[-+]?\d+(?:\.\d+)?|\(\d+(?:\.\d+)?\))$/.test(s))return null;
  return new Decimal(s.startsWith('(')?'-'+s.slice(1,-1):s).toString();
}
export const growth=(current:string,prior:string|null)=>prior!==null&&new Decimal(prior).gt(0)?new Decimal(current).minus(prior).div(prior).mul(100).toFixed(2):null;
export type SourceDocument={report:Material;hash:string;checkedAt:string;pages:PdfPage[];html?:string};
export type StatementCell={metric:string;period:FinancialPeriod;value:string;source:FinancialEvidence};
export type IssuerDocument={cells:StatementCell[];segments:RevenueSegments[];issues:string[];checkedAt:string;stale:boolean};
export function evidence(stock:Instrument,period:FinancialPeriod,doc:SourceDocument,fields:Pick<FinancialEvidence,'row'|'column'|'raw'|'unit'|'scale'> & Partial<FinancialEvidence>):FinancialEvidence {
  return {...doc.report,listingId:stock.id,issuer:stock.name,statement:'income',standard:period.standard,currency:period.currency,
    start:period.start,end:period.end,mode:period.mode,rawValue:rawNumber(fields.raw)||'',direction:'as-reported',
    version:statementVersion,documentHash:doc.hash,checkedAt:doc.checkedAt,...fields,
    url:doc.report.url.split('#')[0]+(fields.page?'#page='+fields.page:''),
  };
}
export function period(end:string,mode:FinancialPeriod['mode'],start:string,currency:string,standard:string,fiscalYear=Number(end.slice(0,4)),fiscalQuarter=Math.ceil(Number(end.slice(5,7))/3)):FinancialPeriod {
  const prefix=currency==='USD'||standard==='国际财务报告准则'?'FY':'';
  return {id:end+':'+mode,end,start,mode,currency,standard,fiscalYear,fiscalQuarter,
    label:prefix+fiscalYear+(mode==='annual'?'':mode==='quarterly'?' Q'+fiscalQuarter:' '+['','一季度累计','上半年','前三季','全年累计'][fiscalQuarter]),values:{}};
}
export function lines(page:PdfPage) {
  const result:{y:number;items:PdfText[];text:string}[]=[];
  for(const item of page.items.filter(i=>i.text.trim()).sort((a,b)=>b.y-a.y||a.x-b.x)) {
    let row=result.find(r=>Math.abs(r.y-item.y)<1.6);
    if(!row){row={y:item.y,items:[],text:''};result.push(row);}
    row.items.push(item);row.text=compact(row.items.map(i=>i.text).join(''));
  }
  return result;
}
export function emptySegments(stock:Instrument,p:FinancialPeriod,note='本期主营构成尚未收录'):RevenueSegments {
  return {listingId:stock.id,period:periodReference(p),currency:p.currency,standard:p.standard,status:'unavailable',dimension:'业务',
    denominator:{label:'合并营业收入',value:null,priorValue:null,yoy:null,priorPeriod:null},rows:[],sources:[],coverage:'partial',note,
    checkedAt:new Date().toISOString(),stale:false,issues:[]};
}
