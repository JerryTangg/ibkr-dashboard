import Decimal from 'decimal.js';
import type {Instrument} from '../watchlist/types';
import {compact, emptySegments, evidence, lines, period, rawNumber, type IssuerDocument, type SourceDocument} from './report-evidence';

// Product, channel and geography remain separate dimensions. Accept the
// identified cumulative product table only; never subtract these disclosures.
export function parseMoutai(stock:Instrument,end:string,doc:SourceDocument):IssuerDocument {
  const result:IssuerDocument={cells:[],segments:[],issues:[],checkedAt:doc.checkedAt,stale:false};
  const identity=compact(doc.pages.slice(0,2).flatMap(p=>p.items.map(i=>i.text)).join(''));
  if(stock.id!=='SH:600519'||!identity.includes('证券代码:600519')&&!identity.includes('证券代码：600519')||
    !identity.includes(end.slice(0,4)+'年第三季度')||!end.endsWith('09-30')||!identity.includes('贵州茅台酒股份有限公司'))throw Error('MOUTAI_REPORT_IDENTITY_OR_PERIOD');
  for(const page of doc.pages) {
    const rows=lines(page),joined=rows.map(r=>r.text).join('');
    if(!joined.includes('单位:万元')&&!joined.includes('单位：万元'))continue;
    if(!joined.includes('币种:人民币')&&!joined.includes('币种：人民币'))continue;
    if(!joined.includes('年初至报告期末')||!joined.includes('主营业务收入')||!joined.includes('按产品档次'))continue;
    const product=rows.find(r=>r.text.includes('茅台酒系列酒')&&r.items.some(i=>compact(i.text)==='茅台酒'));
    if(!product)continue;
    const numeric=rows.filter(r=>r.y<product.y&&product.y-r.y<65).find(r=>r.items.filter(i=>rawNumber(i.text)!==null).length===6);
    if(!numeric)continue;
    const values=numeric.items.filter(i=>rawNumber(i.text)!==null).sort((a,b)=>a.x-b.x);
    const products=product.items.filter(i=>['茅台酒','系列酒'].includes(compact(i.text))).sort((a,b)=>a.x-b.x);
    if(products.length!==2)continue;
    const p=period(end,'cumulative',end.slice(0,4)+'-01-01','CNY','中国会计准则'),data=emptySegments(stock,p);
    data.status='ready';data.dimension='产品';data.coverage='complete';
    data.rows=products.map((item,index)=>{
      const label=compact(item.text),raw=values[index].text,value=new Decimal(rawNumber(raw)!).mul(10000).toString();
      return {id:label,label,originalLabel:label,value,priorValue:null,share:null,yoy:null,shareBasis:'calculated',yoyBasis:'calculated',
        sources:[evidence(stock,p,doc,{statement:'segments',row:'按产品档次 · '+label+' · 主营业务收入',column:'年初至报告期末',raw,unit:'万元人民币',scale:'10000',page:page.page})]};
    });
    const sum=data.rows.reduce((s,r)=>s.plus(r.value),new Decimal(0));
    // Independently cross-check the published channel/geography totals.
    for(const pair of [[2,3],[4,5]])if(!new Decimal(rawNumber(values[pair[0]].text)!).plus(rawNumber(values[pair[1]].text)!).mul(10000).eq(sum))throw Error('MOUTAI_DIMENSION_RECONCILIATION');
    data.denominator={label:'主营业务收入小计',value:sum.toString(),priorValue:null,yoy:null,priorPeriod:null};
    for(const row of data.rows)row.share=sum.gt(0)?new Decimal(row.value).div(sum).mul(100).toFixed(2):null;
    data.sources=data.rows.flatMap(r=>r.sources);data.checkedAt=doc.checkedAt;
    data.note='占比以按产品披露的主营业务收入小计为分母；财务报表营业收入包含其他业务，范围不同。';
    if(/调整前|调整后|重列|重述/.test(joined))data.issues.push('原文含调整比较口径，尚未核实的同比不计算。');
    result.segments.push(data);return result;
  }
  throw Error('MOUTAI_PRODUCT_TABLE_UNRECOGNIZED');
}
