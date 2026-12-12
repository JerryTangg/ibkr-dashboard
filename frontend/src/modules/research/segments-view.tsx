import {useEffect, useRef, useState} from 'react';
import {ArrowLeft, ArrowRight, ChevronDown, FileText, RefreshCw} from 'lucide-react';
import type {FinancialPeriod, Material, PeriodReference, Research, RevenueSegments, SegmentRow} from '@backend/research/types';
import {Button} from '../shared/controls';
import {request} from '../watchlist/model';
import {Directories, SourceLink} from './materials';
import {amountUnit, formatValue, modeNames, periodRange} from './model';
import {Evidence} from './statement-detail';
import './statements.css';

const percent=(raw:string|null)=>raw===null?'—':(Number(raw)>0?'+':'')+raw+'%';
const tone=(raw:string|null)=>raw!==null&&Number(raw)>0?'research-up':raw!==null&&Number(raw)<0?'research-down':'';
const amount=(raw:string,currency:string)=>formatValue(raw,{id:'revenue',label:'收入',statement:'income'},currency);
function SegmentEvidence({row,formatted}:{row:SegmentRow;formatted?:string}) {
  return <details className="segment-row-evidence"><summary aria-label={row.label+'，查看原数与公告'}><span>{row.label} <ChevronDown size={12}/></span>{formatted&&<strong>{formatted}</strong>}</summary><p>原文分类：{row.originalLabel}</p>
    <Evidence sources={row.sources}/></details>;
}
export function SegmentsView({research,period,alternative,back,openAlternative,materials}:{
  research:Research;period:FinancialPeriod;alternative:boolean;back:()=>void;openAlternative:(p:PeriodReference)=>void;materials:Material[];
}) {
  const key=research.instrument.id+'/'+period.id,cache=useRef(new Map<string,RevenueSegments>()),heading=useRef<HTMLHeadingElement>(null);
  const [attempt,setAttempt]=useState(0),[state,setState]=useState<{key:string;data:RevenueSegments|null;loading:boolean;error:string}>({key:'',data:null,loading:true,error:''});
  const result=state.key===key?state.data:null,loading=state.key!==key||state.loading;
  useEffect(()=>{
    const controller=new AbortController();
    setState({key,data:cache.current.get(key)||null,loading:true,error:''});
    request<RevenueSegments>('research/'+encodeURIComponent(research.instrument.id)+'/segments?period='+encodeURIComponent(period.id)+(attempt?'&refresh=1':''),
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(50000)])})
      .then(data=>{if(controller.signal.aborted)return;cache.current.set(key,data);setState({key,data,loading:false,error:''});})
      .catch(error=>{if(!controller.signal.aborted)setState(old=>old.key===key?{...old,loading:false,error:(error as Error).message}:old);});
    return ()=>controller.abort();
  },[key,attempt]);
  useEffect(()=>{heading.current?.focus({preventScroll:true});},[key]);
  const display=result?.period||period,unit=amountUnit(result?.currency||period.currency),currency=result?.currency||period.currency;
  const sources=result?.sources||[],fallback=sources.length?sources:materials.slice(0,1);
  const unique=[...new Map(fallback.map(s=>[s.url,s])).values()];
  const failed=!!state.error||result?.status==='error',ready=result?.status==='ready';
  return <section className="revenue-composition" aria-label="主营构成" onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();back();}}}>
    <button type="button" className="composition-return" onClick={back}><ArrowLeft size={15}/>{alternative?'返回单季构成':'营业收入'}</button>
    <header className="composition-heading"><h2 ref={heading} tabIndex={-1}>主营构成</h2>
      <p>{modeNames[display.mode]} · {display.label} · {periodRange({...period,...display})}</p></header>
    {ready&&(result?.stale||state.error)&&<div className="composition-refresh" role="status"><p>本次刷新未完成，显示上次核实的公告版本。</p>
      <Button variant="ghost" size="small" disabled={loading} onClick={()=>setAttempt(n=>n+1)}>重新加载</Button></div>}
    {ready&&result ? <>
      <div className="composition-total"><div><span>{result.denominator.label}</span><p><strong>{result.denominator.value!==null?amount(result.denominator.value,currency):'—'}</strong><small>{unit}</small></p></div>
        <div className="composition-prior"><span>上年同期 · {result.denominator.priorPeriod?.label||'可比期尚未收录'}</span><p>
          <b>{result.denominator.priorValue!==null?amount(result.denominator.priorValue,currency):'—'}</b>
          <small className={tone(result.denominator.yoy)}>同比 {percent(result.denominator.yoy)}</small></p></div></div>
      <div className="composition-section-heading"><h3>按{result.dimension}划分</h3><small>{unit}</small></div>
      <table className="composition-table"><caption className="sr-only">按{result.dimension}披露的原币收入、占比与同比</caption><thead><tr>
        <th scope="col">{result.dimension}</th><th scope="col">收入</th><th scope="col">占比</th><th scope="col">同比</th></tr></thead>
        <tbody>{result.rows.map(row=><tr key={row.id}><th scope="row"><SegmentEvidence row={row}/></th>
          <td>{amount(row.value,currency)}</td><td><div className="composition-share"><progress max={100} value={Math.max(0,Math.min(100,Number(row.share)||0))} aria-hidden="true"/><span>{row.share!==null?row.share+'%':'—'}</span></div></td>
          <td className={tone(row.yoy)}>{row.yoy!==null?percent(row.yoy):'—'}{row.reason&&<small className="composition-reason">{row.reason}</small>}</td></tr>)}</tbody></table>
      <div className="composition-mobile">{result.rows.map(row=><article key={row.id} className="composition-item" aria-label={row.label}><SegmentEvidence row={row} formatted={amount(row.value,currency)}/>
        <p><span>占比 {row.share!==null?row.share+'%':'—'}</span><span className={tone(row.yoy)}>同比 {percent(row.yoy)}</span></p>
        <progress max={100} value={Math.max(0,Math.min(100,Number(row.share)||0))} aria-hidden="true"/>
        {row.reason&&<p className="composition-reason">{row.reason}</p>}</article>)}</div>
      <p className="composition-note">{result.coverage==='partial'?'仅收录部分已核实分项。 ':''}{result.note}{result.denominator.value==='0'?' 分母为零，占比不适用。':''}</p>
      {!!result.issues.length&&!result.stale&&<p className="composition-note" role="status">{result.issues.join(' ')}</p>}
    </> : loading ? <p className="composition-loading" role="status"><RefreshCw size={17} className="spin"/>正在核对本期主营构成…</p> :
      <div className="composition-empty"><h3>{failed?'本期构成暂时未能加载':result?.alternative?'本季构成尚未收录':'本期主营构成尚未收录'}</h3>
        <p>{failed?'可以重试，或直接查看本期业绩公告。':result?.note.replace(/^本季构成尚未收录[。.]?/,'')||'当前公司或期间的构成尚未核实，可从官方披露资料查看原文。'}</p>
        {failed?<Button disabled={loading} onClick={()=>setAttempt(n=>n+1)}>重新加载</Button>:result?.alternative&&<Button variant="primary" onClick={()=>openAlternative(result.alternative!)}>
          看{result.alternative.label.includes('前三季')?'前三季':result.alternative.label.includes('上半年')?'上半年':'同期'}累计 <ArrowRight size={16}/></Button>}
      </div>}
    {!!unique.length&&<div className="composition-sources"><FileText size={17} aria-hidden="true"/>{unique.map(s=><SourceLink key={s.url}
      item={{...s,title:s.title+('page'in s&&s.page?' · 第 '+s.page+' 页':'section'in s&&s.section?' · '+s.section:'')}}/>)}</div>}
    {ready&&<details className="composition-version"><summary>分母与来源版本</summary><Evidence sources={sources}/></details>}
    {!ready&&!loading&&<Directories items={research.directories}/>}
  </section>;
}
