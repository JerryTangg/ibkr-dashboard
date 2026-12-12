import Decimal from 'decimal.js';
import type {Instrument} from '../watchlist/types';
import {periodReference} from './periods';
import {cleanText} from './upstream';
import {emptySegments, evidence, growth, period, rawNumber, type IssuerDocument, type SourceDocument} from './report-evidence';

const text=(s:string)=>cleanText(s).replace(/&#(?:x([a-f0-9]+)|(\d+));/gi,(_,h,d)=>String.fromCodePoint(parseInt(h||d,h?16:10))).replace(/\s+/g,' ').trim();
const rowCells=(s:string)=>[...s.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)].map(m=>text(m[1])).filter(Boolean);
const translated:Record<string,string>={'Productivity and Business Processes':'生产力与业务流程','Intelligent Cloud':'智能云','More Personal Computing':'更多个人计算'};
const names:Record<string,string>={'Revenue':'revenue','Total revenue':'revenue','Cost of revenue':'cost','Total cost of revenue':'cost','Gross margin':'gross','Operating income':'operating','Net income':'profit',
  'Diluted':'eps','Cash and cash equivalents':'cash','Total assets':'assets','Total liabilities':'liabilities',"Total stockholders’ equity":'equity',"Total stockholders\u0027 equity":'equity',
  'Total current assets':'currentAssets','Total current liabilities':'currentLiabilities','Net cash from operations':'operatingCash',
  'Net cash used in investing':'investingCash','Net cash used in financing':'financingCash','Additions to property and equipment':'capex'};

export function parseMicrosoft(stock:Instrument,expectedEnd:string,doc:SourceDocument):IssuerDocument {
  const result:IssuerDocument={cells:[],segments:[],issues:[],checkedAt:doc.checkedAt,stale:false},html=doc.html||'';
  const year=Number(expectedEnd.slice(0,4)),month=Number(expectedEnd.slice(5,7)),fy=year+(month>=7?1:0),q=({'09':1,'12':2,'03':3,'06':4} as Record<string,number>)[expectedEnd.slice(5,7)];
  const months:Record<number,string>={3:'March',6:'June',9:'September',12:'December'};
  const identity=text(html);
  if(stock.id!=='NASDAQ:MSFT'||!q||!identity.includes('Earnings Release FY'+String(fy).slice(-2)+' Q'+q)||
    !identity.includes('Microsoft Corp.')||!identity.includes(months[month]+' '+Number(expectedEnd.slice(8))+', '+year))throw Error('MICROSOFT_REPORT_IDENTITY_OR_PERIOD');
  const quarter=period(expectedEnd,'quarterly',expectedEnd.slice(0,4)+'-'+String(month-2).padStart(2,'0')+'-01','USD','美国通用会计准则',fy,q);
  const ytd=period(expectedEnd,q===4?'annual':'cumulative',(fy-1)+'-07-01','USD',quarter.standard,fy,q);
  const prior=(p:typeof quarter)=>period((Number(p.end.slice(0,4))-1)+p.end.slice(4),p.mode,(Number(p.start.slice(0,4))-1)+p.start.slice(4),p.currency,p.standard,fy-1,q);
  const tables=[...html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)].map(m=>{
    let caption=/<caption\b[^>]*>([\s\S]*?)<\/caption>/i.exec(m[2])?.[1]||'';
    // New issuer pages moved captions into explicitly labelled sibling nodes.
    // Resolve only the table's own ARIA references, never nearby prose.
    if(!caption) {
      const ids=/aria-labelledby=["']([^"']+)["']/i.exec(m[1])?.[1].split(/\s+/)||[];
      const titles=ids.filter(id=>/^[\w-]+$/.test(id)).map(id=>{
        const matches=[...html.matchAll(new RegExp('<([a-z][a-z0-9]*)\\b[^>]*\\bid=["\\\']'+id+'["\\\'][^>]*>([\\s\\S]*?)<\\/\\1>','gi'))];
        return matches.length===1?matches[0][2]:'';
      });
      if(titles.length===ids.length&&titles.every(Boolean))caption=titles.join(' ');
    }
    return {table:m[2],caption:text(caption).toUpperCase()};
  });
  let revenue:{current:string;prior:string}|undefined;
  for(const {table,caption} of tables) {
    const kind=/^(?:MICROSOFT CORPORATION )?INCOME STATEMENTS/.test(caption)?'income':caption.startsWith('BALANCE SHEETS')?'balance':caption.startsWith('CASH FLOWS STATEMENTS')?'cash':null;
    if(!kind||!caption.includes('IN MILLIONS')||/RMB|HKD|人民币|港元/.test(caption))continue;
    const head=text(table.split(/<tbody/i)[0]);
    if(kind!=='balance'&&!head.includes('Three Months Ended')&&!head.includes('Six Months Ended')&&!head.includes('Nine Months Ended')&&!head.includes('Year Ended'))continue;
    if(!head.includes(String(year))||!head.includes(kind==='balance'?months[month]:String(year-1)))continue;
    let eps=false,shares=false;
    for(const match of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells=rowCells(match[1]),label=cells[0]||'';
      if(label.startsWith('Earnings per share')){eps=true;shares=false;continue;}
      if(label.startsWith('Weighted average shares')){shares=true;eps=false;continue;}
      const metric=names[label];if(!metric||(metric==='eps'&&(!eps||shares)))continue;
      const values=cells.slice(1).flatMap(raw=>rawNumber(raw)!==null?[{raw,value:rawNumber(raw)!}]:[]);
      if(![2,4].includes(values.length))continue;
      const basis=kind==='balance'?quarter:kind==='cash'&&q>1&&!head.includes('Three Months Ended')?ytd:quarter;
      for(let i=0;i<values.length;i++) {
        if(kind==='balance'&&i!==0)continue;
        const slot=i>=2?ytd:basis,p=i%2===0?slot:prior(slot);
        const source=evidence(stock,p,doc,{statement:kind,mode:kind==='balance'?'instant':p.mode,start:kind==='balance'?p.end:p.start,
          row:label,column:kind==='balance'?p.end:p.start+' 至 '+p.end,raw:values[i].raw,unit:metric==='eps'?'美元/股':'百万美元',scale:metric==='eps'?'1':'1000000',
          section:caption.split(' (')[0],...(metric==='eps'?{denominator:'发行人披露的 Diluted weighted average shares'}:{})});
        result.cells.push({metric,period:p,value:new Decimal(values[i].value).mul(metric==='eps'?1:1e6).toString(),source});
        if(metric==='profit')result.cells.push({metric:'parent',period:p,value:new Decimal(values[i].value).mul(1e6).toString(),source});
      }
      if(metric==='revenue'&&kind==='income')revenue={current:new Decimal(values[0].value).mul(1e6).toString(),prior:new Decimal(values[1].value).mul(1e6).toString()};
    }
  }
  for(const {table,caption} of tables) {
    if(!/^SEGMENT (?:RESULTS|REVENUE AND OPERATING INCOME)/.test(caption)||!caption.includes('IN MILLIONS')||/RMB|HKD|人民币|港元/.test(caption)||!revenue)continue;
    const head=text(table.split(/<tbody/i)[0]);
    if(!head.includes('Three Months Ended')||!head.includes(String(year))||!head.includes(String(year-1)))continue;
    const data=emptySegments(stock,quarter);data.status='ready';data.coverage='complete';
    data.denominator={label:'合并营业收入',value:revenue.current,priorValue:revenue.prior,priorPeriod:periodReference(prior(quarter)),yoy:growth(revenue.current,revenue.prior)};
    let segment='';
    for(const match of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells=rowCells(match[1]);
      if(cells.length===1){segment=/^(?:Total|Revenue|Operating income|\d{4}|Three Months Ended.*)$/i.test(cells[0])?'':cells[0];continue;}
      if(!segment||cells[0]!=='Revenue')continue;
      const values=cells.slice(1).filter(v=>v!=='$');if(![2,4].includes(values.length)||rawNumber(values[0])===null)continue;
      const value=new Decimal(rawNumber(values[0])!).mul(1e6).toString(),priorRaw=rawNumber(values[1]),base=priorRaw===null?null:new Decimal(priorRaw).mul(1e6).toString();
      const make=(p:typeof quarter,raw:string)=>evidence(stock,p,doc,{statement:'segments',row:segment+' · Revenue',column:p.start+' 至 '+p.end,raw,unit:'百万美元',scale:'1000000',section:'SEGMENT RESULTS'});
      data.rows.push({id:segment,label:translated[segment]||segment,originalLabel:segment,value,priorValue:base,
        share:new Decimal(revenue.current).gt(0)?new Decimal(value).div(revenue.current).mul(100).toFixed(2):null,yoy:growth(value,base),
        shareBasis:'calculated',yoyBasis:'calculated',sources:[make(quarter,values[0]),...(base!==null?[make(prior(quarter),values[1])]:[])],
        ...(base===null?{reason:'上年同口径原数尚未核实'}:new Decimal(base).lte(0)?{reason:'上年同期基数为零或负数，同比增幅不适用'}:{})});
    }
    if(!data.rows.length)continue;
    if(!data.rows.reduce((sum,r)=>sum.plus(r.value),new Decimal(0)).eq(revenue.current)) {data.coverage='partial';data.note='仅列已核实分部，分项合计与合并收入不同。';}
    else data.note='占比和同比按公告原币金额计算。';
    data.sources=data.rows.flatMap(r=>r.sources).slice(0,2);data.checkedAt=doc.checkedAt;result.segments.push(data);
  }
  if(!result.cells.length)throw Error('MICROSOFT_LAYOUT_UNRECOGNIZED');
  return result;
}
