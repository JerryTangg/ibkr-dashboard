import {ArrowRight, ChevronUp, FileText} from 'lucide-react';
import type {FinancialEvidence, FinancialMetric, FinancialPeriod, Material} from '@backend/research/types';
import {SourceLink} from './materials';
import {amountUnit, currencyNames, formatValue, modeNames, periodRange, trendName} from './model';

export const metricUnit=(metric:FinancialMetric,currency:string)=>metric.perShare?(currency==='CNY'?'人民币元':currencyNames[currency]||currency)+'/股':amountUnit(currency);
export function Evidence({sources,derived=false,fallback=[],condensed=false}:{sources:FinancialEvidence[];derived?:boolean;fallback?:Material[];condensed?:boolean}) {
  const source=sources[0];
  const links=sources.some(s=>s.documentHash)?sources:fallback.length?fallback.slice(0,1):sources;
  return <div className={'statement-evidence '+(condensed?'evidence-condensed':'')}>
    {source&&(!condensed||source.direction==='expense'||source.denominator)&&<p><FileText size={15} aria-hidden="true"/><span>{source.documentHash?'原文':'来源科目'}「{source.row}」{source.direction==='expense'?'列作 ': ' · '}{source.raw} {source.unit}。
      {source.direction==='expense'&&'表内按支出金额展示，负值表示冲回。'}{derived&&' 由相邻累计金额换算。'}</span></p>}
    <div className="statement-source-links">{(links.length?links:fallback.slice(0,1)).map((item,i)=><SourceLink key={item.url+':'+i}
      item={{...item,title:item.title+('page' in item&&item.page?' · 第 '+item.page+' 页':'section' in item&&item.section?' · '+item.section:'')}}/>)}</div>
    {source&&<details className="statement-source-meta"><summary>{condensed?'原数与版本':'核对原数与来源版本'}</summary>
      {sources.map((s,i)=><div key={i}><p>{s.issuer} · {s.listingId} · {s.standard} · {s.currency}</p>
        <p>{s.mode==='instant'?'期末 '+s.end:s.start+' 至 '+s.end} · {s.column}</p>
        <p>{s.row} · 原数 {s.raw} {s.unit}（带符号值 {s.rawValue}，原币缩放 {s.scale}）{s.denominator?' · '+s.denominator:''}</p>
        <p>{s.published?'公告日期 '+s.published+' · ':''}核对 {s.checkedAt.slice(0,10)} · {s.version}{s.documentHash?' · SHA-256 '+s.documentHash.slice(0,16):' · 结构化来源未附发行人文件版本'}</p>
        {s.archiveUrl&&<SourceLink item={{title:'核验时留存的原文',url:s.archiveUrl,source:s.source}}/>}</div>)}
    </details>}
  </div>;
}
export function StatementLineDetail({metric,selected,history,close,openSegments,fallback}:{
  metric:FinancialMetric;selected:FinancialPeriod;history:FinancialPeriod[];close:()=>void;openSegments:()=>void;fallback:Material[];
}) {
  const value=selected.values[metric.id],base=value?.comparison;
  const baseSource=base?.financialSources?.find(s=>s.documentHash)||base?.reports?.[0]||base?.financialSources?.[0];
  return <div className="statement-line-detail" id={'line-detail-'+metric.id}>
    <div className="statement-detail-heading"><h3>{metric.label}明细</h3><button type="button" onClick={close}>收起 <ChevronUp size={14}/></button></div>
    <p className="statement-period">{selected.label} · {metricUnit(metric,selected.currency)} · {selected.standard}</p>
    <p className="statement-period">{metric.instant?'期末余额 · '+selected.end:modeNames[selected.mode]+'发生额 · '+periodRange(selected)}</p>
    <div className="statement-baseline"><span>{baseSource?<SourceLink item={{...baseSource,title:'上年同期'+(metric.instant?'末':'')+' '+(base?.period?.label||'')+('page'in baseSource&&baseSource.page?' · 第 '+baseSource.page+' 页':'')}}>
      上年同期{metric.instant?'末':''} {base?.period?.label||''}</SourceLink>:<>上年同期{metric.instant?'末':''} {base?.period?.label||''}</>}</span><strong>
      {base?.value!=null?formatValue(base.value,metric,selected.currency):'—'}</strong></div>
    {base?.reason&&<p className="statement-note">{base.reason}</p>}
    <h4>{metric.instant?'最近四个报告期末':trendName(selected.mode)}</h4>
    <dl className="statement-history">{[...history].reverse().map(p=>{
      const reading=p.values[metric.id],source=reading?.sources?.find(s=>s.documentHash)||p.reports?.[0]||reading?.sources?.[0],label=metric.instant?p.end:p.label;
      return <div key={p.id} className={p.id===selected.id?'is-latest':''}><dt>{source?<SourceLink item={{...source,
        title:label+' · '+('documentHash'in source&&source.documentHash?'公告':'listingId'in source?'数据来源':'公告')+('page'in source&&source.page?' · 第 '+source.page+' 页':'')}}>{label}</SourceLink>:label}</dt>
        <dd>{reading?formatValue(reading.value,metric,p.currency)+(reading.derived?' *':''):'—'}
          {!reading&&<small>本页暂未收录</small>}</dd></div>;
    })}</dl>
    {history.some(p=>p.values[metric.id]?.derived)&&<p className="statement-note">* 单季金额由同一财年相邻累计金额换算；原数与两个来源见下方。</p>}
    <Evidence sources={value?.sources||[]} derived={value?.derived} fallback={selected.reports?.length?selected.reports:fallback} condensed/>
    {!value&&<p className="statement-note">本页暂未收录这一科目的同口径原数，可查看本期公告。</p>}
    {metric.id==='revenue'&&<button type="button" className="statement-segment-entry" onClick={openSegments}>看主营构成 <ArrowRight size={15}/></button>}
  </div>;
}
