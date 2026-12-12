import Decimal from 'decimal.js';
import type {Instrument} from '../watchlist/types';
import type {FinancialPeriod, RevenueSegments} from './types';
import {periodReference} from './periods';
import {compact, emptySegments, evidence, growth, lines, period, rawNumber, type IssuerDocument, type SourceDocument} from './report-evidence';

const digits:Record<string,string>={零:'0',〇:'0',一:'1',二:'2',三:'3',四:'4',五:'5',六:'6',七:'7',八:'8',九:'9'};
const cnNumber=(s:string):number=>s.includes('十')?(Number(digits[s.split('十')[0]]||1)*10+Number(digits[s.split('十')[1]]||0)):Number([...s].map(c=>digits[c]??c).join(''));
const chineseDate=(year:string,date:string)=>{
  const m=/^([一二三四五六七八九十]+)月([一二三四五六七八九十]+)日$/.exec(date);
  return m?String(cnNumber(year.replace('年','')))+'-'+String(cnNumber(m[1])).padStart(2,'0')+'-'+String(cnNumber(m[2])).padStart(2,'0'):null;
};
const labels:Record<string,string>={收入:'revenue',收入成本:'cost',毛利:'gross',經營盈利:'operating',期內盈利:'profit',
  本公司權益持有人應佔盈利:'parent',本公司權益持有人:'parent',銷售及市場推廣開支:'selling',一般及行政開支:'administration'};
const translated:Record<string,string>={增值服務:'增值服务',營銷服務:'营销服务',金融科技及企業服務:'金融科技及企业服务',其他:'其他'};

export function parseTencent(stock:Instrument,expectedEnd:string,doc:SourceDocument):IssuerDocument {
  const result:IssuerDocument={cells:[],segments:[],issues:[],checkedAt:doc.checkedAt,stale:false};
  const identity=compact(doc.pages[0]?.items.map(i=>i.text).join('')||'');
  const title=/截至([二零〇一三四五六七八九]{4})年([一二三四五六七八九十]+月[一二三四五六七八九十]+日)止/.exec(identity);
  if(stock.market!=='HK'||!['00700','80700'].includes(stock.code)||!/股份代號[:：]?700\(港幣櫃台\).*80700\(人民幣櫃台\)/.test(identity)||
    !title||chineseDate(title[1],title[2])!==expectedEnd)throw Error('TENCENT_REPORT_IDENTITY_OR_PERIOD');
  for(const page of doc.pages) {
    const rows=lines(page);
    const numbers=(row:typeof rows[number])=>row.items.filter(i=>rawNumber(i.text)!==null && i.x>page.width*.3);
    const label=(row:typeof rows[number])=>compact(row.items.filter(i=>i.x<page.width*.4 && rawNumber(i.text)===null).map(i=>i.text).join(''));
    const first=rows.find(r=>(label(r)==='收入'||label(r)==='增值服務')&&numbers(r).length>=1);
    if(!first)continue;
    const header=rows.find(r=>r.y>first.y && /截至下列日期止(?:三|六|九|十二)個月/.test(r.text));
    if(!header || !rows.some(r=>r.y>first.y && r.y<header.y && r.text.includes('人民幣百萬元')))continue;
    const months=/止(三|六|九|十二)個月/.exec(header.text)![1];
    const mode=months==='三'?'quarterly':months==='十二'?'annual':'cumulative';
    const cols=page.items.filter(i=>i.y>first.y&&i.y<header.y&&/^[二零〇一三四五六七八九]{4}年?$/.test(compact(i.text)))
      .sort((a,b)=>a.x-b.x).flatMap(i=>{
        const d=page.items.filter(d=>d.y<i.y&&d.y>=i.y-30&&Math.abs(d.x+d.width/2-i.x-i.width/2)<25&&/月.*日/.test(compact(d.text)))
          .sort((a,b)=>Math.abs(a.x+a.width/2-i.x-i.width/2)-Math.abs(b.x+b.width/2-i.x-i.width/2))[0];
        const end=d?chineseDate(compact(i.text),compact(d.text)):null;
        if(!end)return [];
        const start=mode==='quarterly'?end.slice(0,4)+'-'+String(Number(end.slice(5,7))-2).padStart(2,'0')+'-01':end.slice(0,4)+'-01-01';
        return [{x:i.x,center:i.x+i.width/2,p:period(end,mode,start,'CNY','国际财务报告准则')}];
      });
    if(cols.length<2 || (mode!=='quarterly'&&cols.length!==2) || cols[0].p.end!==expectedEnd)continue;
    const numberAt=(row:typeof rows[number],index:number)=>numbers(row).filter(n=>Math.abs(n.x+n.width/2-cols[index].center)<40)
      .sort((a,b)=>Math.abs(a.x+a.width/2-cols[index].center)-Math.abs(b.x+b.width/2-cols[index].center))[0];
    const segmentTable=rows.some(r=>r.y>first.y && r.text.includes('佔收入總額百分比'));
    if(segmentTable && label(first)==='增值服務') {
      const total=rows.find(r=>r.y<first.y&&label(r)==='本集團'&&numberAt(r,0));
      if(!total)continue;
      const totalNumbers=[numberAt(total,0),numberAt(total,1)],p=cols[0].p,base=cols[1].p;
      const source=evidence(stock,p,doc,{statement:'segments',row:'本集團',column:p.end+' · 收入',raw:totalNumbers[0].text,unit:'百万元人民币',scale:'1000000',page:page.page});
      const data=emptySegments(stock,p);data.status='ready';data.coverage='complete';data.sources=[source];
      data.denominator={label:'合并营业收入',value:new Decimal(rawNumber(totalNumbers[0].text)!).mul(1e6).toString(),
        priorValue:totalNumbers[1]?new Decimal(rawNumber(totalNumbers[1].text)!).mul(1e6).toString():null,priorPeriod:periodReference(base),yoy:null};
      data.denominator.yoy=growth(data.denominator.value!,data.denominator.priorValue);
      for(const row of rows.filter(r=>r.y<=first.y&&r.y>total.y)) {
        const ns=[numberAt(row,0),numberAt(row,1)],name=label(row),percents=row.items.filter(i=>/^[-+]?\d+(?:\.\d+)?%$/.test(compact(i.text)));
        if(!name||!ns[0]||cols.length<4)continue;
        const share=percents.filter(i=>Math.abs(i.x+i.width/2-cols[2].center)<40).sort((a,b)=>Math.abs(a.x+a.width/2-cols[2].center)-Math.abs(b.x+b.width/2-cols[2].center))[0];
        const yoy=percents.find(i=>i.x+i.width/2>cols[1].center+20&&i.x+i.width/2<cols[2].center-20);
        const rowSource=evidence(stock,p,doc,{statement:'segments',row:name,column:p.end+' · 收入／同比／占比',raw:ns[0].text,unit:'百万元人民币',scale:'1000000',page:page.page});
        const priorSource=ns[1]?evidence(stock,base,doc,{statement:'segments',row:name,column:base.end+' · 收入',raw:ns[1].text,unit:'百万元人民币',scale:'1000000',page:page.page}):null;
        data.rows.push({id:name,label:translated[name]||name,originalLabel:name,value:new Decimal(rawNumber(ns[0].text)!).mul(1e6).toString(),
          priorValue:ns[1]?new Decimal(rawNumber(ns[1].text)!).mul(1e6).toString():null,share:share?compact(share.text).replace('%',''):null,
          yoy:yoy&&ns[1]&&new Decimal(rawNumber(ns[1].text)!).gt(0)?compact(yoy.text).replace('%',''):null,
          shareBasis:'disclosed',yoyBasis:'disclosed',sources:[rowSource,...(priorSource?[priorSource]:[])],
          ...(!ns[1]?{reason:'上年同口径原数尚未核实'}:!yoy?{reason:'公告未提供可比同比'}:{})});
      }
      if(!data.rows.length)continue;
      if(!data.rows.reduce((sum,r)=>sum.plus(r.value),new Decimal(0)).eq(data.denominator.value!)) {
        data.coverage='partial';data.note='仅列已核实的披露分项，分项合计与合并营业收入不同。';
      } else data.note='分部占比和同比沿用公告精度。';
      data.checkedAt=doc.checkedAt;result.segments.push(data);continue;
    }
    for(const row of rows.filter(r=>r.y<=first.y)) {
      const name=label(row);let metric=labels[name];
      if(name==='－攤薄'||name==='-攤薄') {
        const epsHeader=rows.filter(r=>r.y>row.y&&r.y<first.y&&r.text.includes('每股盈利')).at(-1);
        if(!epsHeader||epsHeader.text.startsWith('非')||!epsHeader.text.includes('每股人民幣元'))continue;
        metric='eps';
      }
      if(!metric)continue;
      for(let i=0;i<cols.length;i++) {
        const cell=numberAt(row,i);if(!cell)continue;
        const p=cols[i].p,raw=rawNumber(cell.text)!;
        const expense=['cost','selling','administration'].includes(metric);
        const source=evidence(stock,p,doc,{row:metric==='eps'?'每股盈利－攤薄':name,column:p.end+'止'+months+'个月',raw:cell.text,
          unit:metric==='eps'?'人民币元/股':'百万元人民币',scale:metric==='eps'?'1':'1000000',page:page.page,
          direction:expense?'expense':'as-reported',...(metric==='eps'?{denominator:'发行人披露的稀释加权平均普通股，未由累计 EPS 相减'}:{})});
        result.cells.push({metric,period:p,value:new Decimal(raw).mul(metric==='eps'?1:1e6).mul(expense?-1:1).toString(),source});
      }
    }
  }
  for(const p of new Set(result.cells.map(c=>c.period.id))) {
    const cells=result.cells.filter(c=>c.period.id===p),find=(id:string)=>cells.find(c=>c.metric===id)?.value;
    const revenue=find('revenue'),cost=find('cost'),gross=find('gross');
    if(revenue&&cost&&gross&&!new Decimal(revenue).minus(cost).eq(gross))throw Error('TENCENT_GROSS_RECONCILIATION');
  }
  if(!result.cells.length)throw Error('TENCENT_LAYOUT_UNRECOGNIZED');
  return result;
}
