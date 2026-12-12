import {useEffect, useRef, useState} from 'react';
import {ArrowRight, Check, Plus, Search, X} from 'lucide-react';
import type {Instrument, WatchList} from '@backend/watchlist/types';
import {Button, TextInput} from '../shared/controls';
import {markets, request, venueName} from './model';

export function StockSearch({list, accept, announce, onOpen}:{list:WatchList|null;accept:(value:WatchList)=>void;announce:(s:string)=>void;onOpen?:(id:string,origin:'search')=>void}) {
  const input=useRef<HTMLInputElement>(null), root=useRef<HTMLDivElement>(null);
  const [query,setQuery]=useState(''), [open,setOpen]=useState(false), [retry,setRetry]=useState(0);
  const [hits,setHits]=useState<Instrument[]>([]), [phase,setPhase]=useState('loading');
  const [active,setActive]=useState(-1), [failed,setFailed]=useState(''), [busy,setBusy]=useState('');
  const adding=useRef(false);
  const show=open && !!query.trim();
  useEffect(()=>{
    if (!show) return;
    const controller=new AbortController();
    setHits([]); setPhase('loading'); setActive(-1); setFailed('');
    const timer=setTimeout(async()=>{
      try {
        const rows=await request<Instrument[]>('instruments/search?q='+encodeURIComponent(query.trim()),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
        if (!controller.signal.aborted) {setHits(rows);setPhase('ready');}
      } catch {if (!controller.signal.aborted) setPhase('error');}
    },150);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[query,show,retry]);
  useEffect(()=>{
    if (!open) return;
    const away=(e:PointerEvent)=>{if (!root.current?.contains(e.target as Node)) setOpen(false);};
    document.addEventListener('pointerdown',away);
    return ()=>document.removeEventListener('pointerdown',away);
  },[open]);
  const saved=new Set(list?.items.map(i=>i.id));
  async function add(stock:Instrument) {
    if (adding.current) return;
    if(saved.has(stock.id)){onOpen?.(stock.id,'search');return;}
    adding.current=true; setBusy(stock.id); setFailed('');
    try {
      accept(await request<WatchList>('watchlist/items/'+encodeURIComponent(stock.id),{method:'PUT'}));
      announce(stock.name+'已加入'+markets[stock.market]+'自选');
    } catch {setFailed(stock.id);}
    finally {adding.current=false;setBusy('');}
  }
  function move(step:number) {
    if (!hits.length) return;
    const idx=((active<0 && step<0?0:active)+step+hits.length*2)%hits.length;
    setActive(idx);document.getElementById('wl-hit-'+idx)?.scrollIntoView({block:'nearest'});
  }
  return <div ref={root} className="wl-search" onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);}}
    onKeyDown={e=>{if (e.key==='Escape') {e.stopPropagation();input.current?.focus();setOpen(false);}}}>
    <div className="wl-input"><Search size={17} aria-hidden="true"/>
      <TextInput ref={input} id="watchlist-stock-search" type="text" autoComplete="off" maxLength={80} role="combobox" aria-label="搜索股票名称或代码"
        aria-autocomplete="list" aria-expanded={show} aria-controls={show?'wl-results':undefined}
        aria-activedescendant={show && active>=0?'wl-hit-'+active:undefined}
        placeholder="搜索股票名称或代码" value={query} onFocus={()=>setOpen(true)}
        onValueChange={s=>{setQuery(s);setOpen(true);setHits([]);setActive(-1);setPhase('loading');}}
        onKeyDown={e=>{
          if (e.nativeEvent.isComposing || e.repeat) return;
          if (e.key==='ArrowDown' || e.key==='ArrowUp') {e.preventDefault();setOpen(true);move(e.key==='ArrowDown'?1:-1);}
          if (e.key==='Enter' && show) {
            const row=active>=0 ? hits[active] : hits[0];
            if (row) {e.preventDefault();void add(row);}
          }
        }}/>
      {query && <Button variant="bare" className="wl-clear" aria-label="清除搜索" onClick={()=>{setQuery('');input.current?.focus();}}><X size={15}/></Button>}
    </div>
    {show && <div className="wl-results">
      <div id="wl-results" role="listbox" aria-label="证券搜索结果">
        {hits.map((stock,index)=><div key={stock.id} id={'wl-hit-'+index} role="option" aria-selected={active===index}
          aria-disabled={!!busy} className={'wl-result '+(active===index?'is-active':'')}
          onPointerDown={e=>{if (e.pointerType==='mouse') e.preventDefault();}}
          onClick={()=>void add(stock)} onMouseEnter={()=>setActive(index)}>
          <span className="wl-identity"><strong title={stock.name}>{stock.name}</strong><small>{venueName(stock)} · {stock.code} · {stock.currency}</small></span>
          <span className="wl-add">{saved.has(stock.id)?<><span className="wl-saved"><Check size={13}/>已在自选</span><strong>看财务</strong><ArrowRight size={14}/></>
            : busy===stock.id?'保存中…':failed===stock.id?'重试添加':<><Plus size={15}/>添加</>}</span>
        </div>)}
      </div>
      {phase==='loading' && <p role="status">正在搜索…</p>}
      {phase==='error' && <p role="alert">证券目录暂时无法读取 <Button size="small" onClick={()=>setRetry(n=>n+1)}>重新搜索</Button></p>}
      {phase==='ready' && !hits.length && <p role="status">没有匹配的股票，试试其他名称或代码。</p>}
    </div>}
  </div>;
}
