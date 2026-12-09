import {useCallback, useEffect, useRef, useState} from 'react';
import {ArrowLeft, RefreshCw} from 'lucide-react';
import type {PeriodMaterials, Research} from '@backend/research/types';
import {Button} from '../shared/controls';
import {request, venueName} from '../watchlist/model';
import {CallsView} from './calls-view';
import {FinancialView} from './financial-view';
import {Directories} from './materials';
import {comparable, initialSelection, saveSelection, type Selection} from './model';
import './research.css';

export function ResearchPage({id,onBack}: {id:string;onBack:()=>void}) {
  const [data,setData]=useState<Research|null>(null), [error,setError]=useState('');
  const [selection,setSelection]=useState(initialSelection);
  const [files,setFiles]=useState<{key:string;data:PeriodMaterials}|null>(null);
  const [retry,setRetry]=useState(0);
  const title=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    const controller=new AbortController();
    setError('');setData(null);setFiles(null);
    request<Research>('research/'+encodeURIComponent(id),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(40000)])})
      .then(value=>{if(controller.signal.aborted)return;setData(value);
        setSelection(old=>{
          const latest=value.periods.at(-1);
          const explicitMode=new URLSearchParams(window.location.search).has('mode');
          const requested=value.periods.some(p=>p.mode===old.mode && (explicitMode || p.end===latest?.end));
          const mode=requested?old.mode:latest?.mode||'quarterly';
          const available=value.periods.filter(p=>p.mode===mode);
          const end=available.find(p=>p.end===old.end)?.end||available.at(-1)?.end||'';
          const selected=comparable(value.periods,mode,end).find(p=>p.end===old.selected)?.end||end;
          return {...old,mode,end,selected};
        });
        requestAnimationFrame(()=>title.current?.focus({preventScroll:true}));
      }).catch(e=>{if(!controller.signal.aborted)setError((e as Error).message);});
    return ()=>controller.abort();
  },[id,retry]);
  const change=useCallback((next:Partial<Selection>)=>setSelection(old=>({...old,...next})),[]);
  useEffect(()=>{if(data?.periods.length)saveSelection(selection);},[data,selection]);
  const period=data?.periods.find(p=>p.mode===selection.mode&&p.end===selection.selected);
  const materialKey=period ? id+'/'+period.id : '';
  const materials=files?.key===materialKey ? files.data : null;
  const loading=!!period && !materials;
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
    {error ? <div className="research-error" role="alert"><p>{error}</p><Button onClick={()=>setRetry(n=>n+1)}>重新读取</Button></div> :
      !data ? <p className="research-loading" role="status"><RefreshCw size={18} className="spin"/>正在读取公司财务与资料…</p> :
      <>
        <header className="research-identity"><h1 ref={title} tabIndex={-1}>{data.instrument.name}</h1>
          <span>{venueName(data.instrument)} · {data.instrument.code}</span></header>
        <div className="research-tabs" role="group" aria-label="投研内容">
          <Button variant="bare" aria-pressed={selection.tab==='financials'} onClick={()=>change({tab:'financials'})}>财务分析</Button>
          <Button variant="bare" aria-pressed={selection.tab==='calls'} onClick={()=>change({tab:'calls'})}>电话会与说明会</Button>
        </div>
        {data.issues.length>0&&<div className="research-issues" role="status">{data.issues.map((text,i)=><p key={i}>{text}</p>)}
          <Button size="small" variant="ghost" onClick={()=>setRetry(n=>n+1)}>重新读取</Button></div>}
        {!data.periods.length ? <div className="research-empty"><h2>先查看公司披露资料</h2><p>找到可靠的财务数值后，会在这里按报告期展示。</p>
          <Directories items={data.directories}/></div> :
          selection.tab==='calls' ? <CallsView data={data} selection={selection} change={change} materials={materials} loading={loading}/> :
            <FinancialView data={data} selection={selection} change={change} materials={materials} loading={loading}/>}
      </>}
  </section>;
}
