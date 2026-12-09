import {ArrowRight, ArrowUpRight, FileText, Mic} from 'lucide-react';
import type {FinancialPeriod, Material, PeriodMaterials} from '@backend/research/types';
import {Button} from '../shared/controls';

export function SourceLink({item, children}: {item:Material;children?:React.ReactNode}) {
  return <a className="research-source-link" href={item.url} target="_blank" rel="noopener noreferrer"
    aria-label={(children ? item.title : item.title)+'，'+item.source+'，在新标签页打开'}>
    {children||item.title}<ArrowUpRight size={15} aria-hidden="true"/>
  </a>;
}
export function Directories({items}: {items:Material[]}) {
  return <div className="research-directories">{items.map(item=><SourceLink key={item.url} item={item}/>)}</div>;
}
export function PeriodSources({period, data, loading, openCalls, compact=false}: {
  period:FinancialPeriod;data:PeriodMaterials|null;loading:boolean;openCalls:()=>void;compact?:boolean;
}) {
  return <section className={'research-period-sources '+(compact?'is-compact':'')} aria-label="选中报告期的材料" aria-busy={loading}>
    <div className="research-source-heading"><div><strong>本期资料 · {period.label}</strong>
      <small>{period.end.replaceAll('-','.')} 期末</small></div>
      <Button variant="ghost" size="small" onClick={openCalls}>本期电话会与说明会<ArrowRight size={15}/></Button>
    </div>
    {loading ? <p role="status" className="research-note">正在核对本期原文…</p> :
      data?.reports.length ? <div className="research-report-links">{data.reports.map(item=><SourceLink item={item} key={item.url}/>)}</div> :
        <p className="research-note">暂未收录本期原文，可从下方官方资料目录查看。</p>}
    {!!data?.issues.length && <p role="status" className="research-note">{data.issues.join(' ')}</p>}
  </section>;
}
export function MaterialRows({items}: {items:Material[]}) {
  return <div className="research-material-rows">{items.map(item=><a href={item.url} target="_blank" rel="noopener noreferrer"
    key={item.url} aria-label={item.title+'，在新标签页打开'}>
    <FileText size={19}/><span><strong>{item.title}</strong><small>{[item.source,item.language,item.format,item.published].filter(Boolean).join(' · ')}</small></span>
    <ArrowUpRight size={17}/></a>)}</div>;
}
export function MeetingIcon() {return <Mic size={21} aria-hidden="true"/>;}
