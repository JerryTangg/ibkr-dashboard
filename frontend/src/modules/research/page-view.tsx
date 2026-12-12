import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {ArrowLeft, RefreshCw} from 'lucide-react';
import type {DisclosedIndicators, PeriodMaterials, Research} from '@backend/research/types';
import {Button} from '../shared/controls';
import {request, venueName} from '../watchlist/model';
import {CallsView} from './calls-view';
import {FinancialView} from './financial-view';
import {Directories} from './materials';
import {initialSelection, resolveSelection, saveSelection, type Selection} from './model';
import {SegmentsView} from './segments-view';
import './research.css';

export function ResearchPage({id,onBack,onQuotes}: {id:string;onBack:()=>void;onQuotes?:()=>void}) {
  const [data,setData]=useState<Research|null>(null), [error,setError]=useState('');
  const [selection,setSelection]=useState(initialSelection);
  const [files,setFiles]=useState<{key:string;data:PeriodMaterials}|null>(null);
  const [retry,setRetry]=useState(0);
  const title=useRef<HTMLHeadingElement>(null);
  const selectedRef=useRef(selection);selectedRef.current=selection;
  const returnScroll=useRef(0),previousSegments=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    setError('');setData(null);setFiles(null);
    request<Research>('research/'+encodeURIComponent(id)+(retry?'?refresh=1':''),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(65000)])})
      .then(value=>{if(controller.signal.aborted)return;setData(value);
        setSelection(old=>resolveSelection(value.periods,old,new URLSearchParams(window.location.search).has('mode')));
        if(!selectedRef.current.segments)requestAnimationFrame(()=>title.current?.focus({preventScroll:true}));
      }).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message);});
    return ()=>controller.abort();
  },[id,retry]);
  const change=useCallback((next:Partial<Selection>,history:'push'|'replace'='replace')=>{
    const old=selectedRef.current;
    if(next.segments&&!old.segments){returnScroll.current=window.scrollY;window.history.replaceState({...window.history.state,researchScroll:window.scrollY},'');}
    const value={...old,...next,...(next.tab==='calls'?{segments:false,segmentPeriod:undefined}:{})};
    selectedRef.current=value;saveSelection(value,history);setSelection(value);
  },[]);
  useEffect(()=>{const restore=()=>setSelection(initialSelection());window.addEventListener('popstate',restore);return()=>window.removeEventListener('popstate',restore);},[]);
  useLayoutEffect(()=>{
    if(selection.segments&&!previousSegments.current)requestAnimationFrame(()=>window.scrollTo(0,0));
    if(!selection.segments&&previousSegments.current)requestAnimationFrame(()=>{
      window.scrollTo(0,window.history.state?.researchScroll??returnScroll.current);
      document.getElementById('statement-row-'+(selection.line||'revenue'))?.focus({preventScroll:true});
    });
    previousSegments.current=!!selection.segments;
  },[selection.segments]);
  function returnSegments() {
    if(window.history.state?.researchDepth>0)window.history.back();
    else if(selection.segmentPeriod)change({segmentPeriod:undefined});
    else change({segments:false,segmentPeriod:undefined,line:'revenue',statement:'income',metric:'revenue'});
  }
  useEffect(()=>{if(data?.periods.length)saveSelection(selection);},[data,selection]);
  const period=data?.periods.find(p=>p.mode===selection.mode&&p.end===selection.selected);
  const statementKey=period?id+'/'+period.id:'';
  const [statementStatus,setStatementStatus]=useState<{key:string;loading:boolean;issue:string}|null>(null);
  useEffect(()=>{
    if(!data||!period)return;
    if(data.statementHistory?.[period.id])return;
    const controller=new AbortController();
    setStatementStatus({key:statementKey,loading:true,issue:''});
    request<Research>('research/'+encodeURIComponent(id)+'/statements?period='+encodeURIComponent(period.id)+(retry?'&refresh=1':''),
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60000)])})
      .then(patch=>{if(controller.signal.aborted)return;setData(old=>old?.instrument.id===id?{
        ...old,metrics:patch.metrics,indicators:patch.indicators,periods:patch.periods.map(p=>{
          const saved=old.periods.find(v=>v.id===p.id)?.indicatorValues?.weightedRoe;
          return saved?{...p,indicatorValues:{...p.indicatorValues,weightedRoe:saved}}:p;
        }),statementHistory:{...old.statementHistory,...patch.statementHistory},issues:patch.issues,stale:patch.stale,
      }:old);setStatementStatus({key:statementKey,loading:false,issue:patch.issues.join(' ')});})
      .catch(()=>{if(!controller.signal.aborted)setStatementStatus({key:statementKey,loading:false,issue:'本期公告科目暂时无法核对，保留已收录值与来源。'});});
    return ()=>controller.abort();
  },[statementKey,retry]);
  const materialKey=period ? id+'/'+period.id : '';
  const materials=files?.key===materialKey ? files.data : null;
  const loading=!!period && !materials;
  const [disclosed,setDisclosed]=useState<{key:string;loading:boolean;issues:string[]}|null>(null);
  const disclosureKey=data?.instrument.market==='CN' && period ? id+'/'+period.end : '';
  useEffect(()=>{
    if(!disclosureKey || !period)return;
    const controller=new AbortController();
    setDisclosed({key:disclosureKey,loading:true,issues:[]});
    request<DisclosedIndicators>('research/'+encodeURIComponent(id)+'/disclosed-indicators?period='+encodeURIComponent(period.id)+(retry?'&refresh=1':''),
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000)])})
      .then(patch=>{if(controller.signal.aborted)return;
        setData(old=>old?.instrument.id===id ? {...old,periods:old.periods.map(p=>{
          const update=patch.periods.find(item=>item.id===p.id);
          return update ? {...p,indicatorValues:{...p.indicatorValues,...update.indicatorValues}} : p;
        })} : old);
        setDisclosed({key:disclosureKey,loading:false,issues:patch.issues});
      }).catch(()=>{if(!controller.signal.aborted)setDisclosed({key:disclosureKey,loading:false,issues:['原文指标暂时无法核对，保留已收录值，可打开本季报表。']});});
    return ()=>controller.abort();
  },[disclosureKey,retry]);
  useEffect(()=>{
    if (!period) return;
    const controller=new AbortController();
    request<PeriodMaterials>('research/'+encodeURIComponent(id)+'/materials?period='+encodeURIComponent(period.id),
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(40000)])})
      .then(data=>{if(!controller.signal.aborted)setFiles({key:materialKey,data});})
      .catch(()=>{if(!controller.signal.aborted)setFiles({key:materialKey,data:{end:period.end,reports:[],meetings:[],checkedAt:'',stale:false,issues:['本期资料暂时未取到，请从官方资料目录查看。']}});});
    return ()=>controller.abort();
  },[materialKey,retry]);
  useEffect(()=>{if(data)document.title='fomo · '+data.instrument.name+' · 个股投研';},[data]);
  return <section className="research-page" aria-label="个股投研">
    <a className="research-back" href="/watchlist" onClick={e=>{if(!e.metaKey&&!e.ctrlKey){e.preventDefault();onBack();}}}><ArrowLeft size={17}/>自选</a>
    {!data&&onQuotes&&<Button variant="bare" onClick={onQuotes}>查看行情</Button>}
    {error ? <div className="research-error" role="alert"><p>{error}</p><Button onClick={()=>setRetry(n=>n+1)}>重新读取</Button></div> :
      !data ? <p className="research-loading" role="status"><RefreshCw size={18} className="spin"/>正在读取公司财务与资料…</p> :
      <>
        <header className="research-identity"><h1 ref={title} tabIndex={-1}>{data.instrument.name}</h1>
          <span>{venueName(data.instrument)} · {data.instrument.code}</span></header>
        <div className="research-tabs" role="group" aria-label="投研内容">
          {onQuotes&&<Button variant="bare" onClick={onQuotes}>行情</Button>}
          <Button variant="bare" aria-pressed={selection.tab==='financials'} onClick={()=>change({tab:'financials'})}>财务分析</Button>
          <Button variant="bare" aria-pressed={selection.tab==='calls'} onClick={()=>change({tab:'calls'})}>电话会与说明会</Button>
        </div>
        {data.issues.length>0&&<div className="research-issues" role="status">{data.issues.map((text,i)=><p key={i}>{text}</p>)}
          <Button size="small" variant="ghost" onClick={()=>setRetry(n=>n+1)}>重新读取</Button></div>}
        {!data.periods.length ? <div className="research-empty"><h2>先查看公司披露资料</h2><p>找到可靠的财务数值后，会在这里按报告期展示。</p>
          <Directories items={data.directories}/></div> :
          selection.tab==='calls' ? <CallsView data={data} selection={selection} change={change} materials={materials} loading={loading}/> :
            <><div hidden={!!selection.segments}>
            {statementStatus?.key===statementKey&&statementStatus.loading&&<p className="statement-checking" role="status">正在核对本期公告科目…</p>}
            {statementStatus?.key===statementKey&&statementStatus.issue&&<p className="statement-checking" role="status">{statementStatus.issue}</p>}
            <FinancialView data={data} selection={selection} change={change} materials={materials} loading={loading}
              checkingDisclosure={!!disclosureKey && (disclosed?.key!==disclosureKey || disclosed.loading)}
              disclosureIssues={disclosed?.key===disclosureKey?disclosed.issues:[]}/></div>
              {selection.segments&&period&&<SegmentsView research={data} period={data.periods.find(p=>p.id===selection.segmentPeriod)||period}
                alternative={!!selection.segmentPeriod} back={returnSegments} materials={materials?.reports||[]}
                openAlternative={p=>change({segmentPeriod:p.id},'push')}/>}</>}
      </>}
  </section>;
}
