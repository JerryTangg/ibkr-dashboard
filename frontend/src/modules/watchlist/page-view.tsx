import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Columns3, ListOrdered, MoreHorizontal, Search, Star, Trash2} from 'lucide-react';
import type {WatchList} from '@backend/watchlist/types';
import {Button} from '../shared/controls';
import {defaults, labels, markets, metrics, request, sorted, visible, type Filter, type Metric} from './model';
import {ListEditor, type Edit} from './editor';
import {StockSearch} from './search';
import {QuoteTable} from './table';
import './watchlist.css';

function preferences() {
  try {
    const value=JSON.parse(localStorage.getItem('fomo.watchlist.columns') || '{}');
    return {desktop:Array.isArray(value.desktop)?metrics.filter(m=>value.desktop.includes(m)):defaults,
      mobile:metrics.includes(value.mobile)?value.mobile as Metric:'percent' as Metric};
  } catch {return {desktop:defaults,mobile:'percent' as Metric};}
}
export function WatchlistPage({onOpen,active=true}: {onOpen?:(id:string)=>void;active?:boolean}) {
  const [list,setList]=useState<WatchList|null>(null), [error,setError]=useState(''), [message,setMessage]=useState('');
  const [market,setMarket]=useState<Filter>('all'), [direction,setDirection]=useState(0);
  const [prefs,setPrefs]=useState(preferences), [mobile,setMobile]=useState(()=>window.matchMedia('(max-width: 760px)').matches);
  const [menu,setMenu]=useState<null|'actions'|'columns'>(null), [edit,setEdit]=useState<Edit|null>(null);
  const menuRoot=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement>(null);
  const generation=useRef(0), host=useRef<HTMLElement>(null);
  const accept=useCallback((value:WatchList)=>{
    setList(old=>!old || value.revision>=old.revision?value:old);setError('');
  },[]);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const ticket=++generation.current;
    try {const result=await request<WatchList>('watchlist',{signal});
      if (ticket===generation.current && !signal?.aborted) accept(result);}
    catch(e) {if(ticket===generation.current && !signal?.aborted) setError((e as Error).message);throw e;}
  },[accept]);
  useEffect(()=>{
    if (edit || !active) return;
    const controller=new AbortController();
    const read=()=>{if(!document.hidden) void refresh(AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])).catch(()=>{});};
    read(); const timer=setInterval(read,30000);
    document.addEventListener('visibilitychange',read);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',read);};
  },[refresh,edit,active]);
  useEffect(()=>{const media=window.matchMedia('(max-width: 760px)');const change=()=>setMobile(media.matches);
    media.addEventListener('change',change);return ()=>media.removeEventListener('change',change);},[]);
  useEffect(()=>{try {localStorage.setItem('fomo.watchlist.columns',JSON.stringify(prefs));} catch {/* Device storage is optional. */}},[prefs]);
  const cols=mobile?[prefs.mobile]:prefs.desktop;
  useEffect(()=>{if (!(mobile?prefs.mobile==='percent':prefs.desktop.includes('percent'))) setDirection(0);},[mobile,prefs]);
  useEffect(()=>{if (!message) return;const timer=setTimeout(()=>setMessage(''),3500);return ()=>clearTimeout(timer);},[message]);
  useEffect(()=>{
    if (!menu) return;
    const away=(e:PointerEvent)=>{if (!menuRoot.current?.contains(e.target as Node)) setMenu(null);};
    document.addEventListener('pointerdown',away);
    menuRoot.current?.querySelector<HTMLElement>('.wl-pop button:enabled,.wl-pop input')?.focus();
    return ()=>document.removeEventListener('pointerdown',away);
  },[menu]);
  const all=list?.items || [], filtered=all.filter(i=>visible(market,i));
  function openEdit(mode:Edit['mode'], held?:string) {
    if (!list || !filtered.length) return;
    setMenu(null);setEdit({base:list,mode,held});
  }
  const restoreMenuFocus=useRef(false);
  useLayoutEffect(()=>{
    if (!edit && restoreMenuFocus.current) {restoreMenuFocus.current=false;trigger.current?.focus();}
  },[edit]);
  function closeEdit() {restoreMenuFocus.current=true;setEdit(null);}
  function focusSearch() {host.current?.querySelector<HTMLInputElement>('[role="combobox"]')?.focus();}
  return <section ref={host} className="watchlist" aria-label="自选股票">
    <div className="wl-top">
      <div className="wl-filters" role="group" aria-label="筛选市场">{(Object.keys(markets) as Filter[]).map(k=>
        <Button variant="bare" key={k} aria-pressed={market===k} disabled={!!edit} onClick={()=>setMarket(k)}>
          {markets[k]} <span>{list?all.filter(i=>visible(k,i)).length:'—'}</span></Button>)}</div>
      {!edit && <StockSearch list={list} accept={accept} announce={setMessage}/>}
    </div>
    {error && <div role="alert" className="wl-error">{error} <Button variant="ghost" size="small" onClick={()=>void refresh().catch(()=>{})}>重新读取</Button></div>}
    {edit && <ListEditor edit={edit} market={market} close={closeEdit}
      saved={value=>{accept(value);closeEdit();setMessage('自选名单已保存');}} reload={async()=>{await refresh();closeEdit();}}/>}
    <div hidden={!!edit}>
      <div className="wl-bar"><h2>自选行情</h2><span className="wl-feedback" role="status">{message}</span>
        <div className="wl-menu" ref={menuRoot} onBlur={e=>{if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(null);}}
          onKeyDown={e=>{if (e.key==='Escape'){setMenu(null);trigger.current?.focus();}}}>
          <Button ref={trigger} variant="ghost" size="icon" aria-label="自选列表操作" aria-expanded={!!menu} aria-controls={menu?'wl-menu-panel':undefined}
            onClick={()=>setMenu(menu?null:'actions')}><MoreHorizontal size={22}/></Button>
          {menu && <div className="wl-pop" id="wl-menu-panel">{menu==='actions'?<>
            <Button variant="bare" disabled={!filtered.length} onClick={()=>openEdit('order')}><ListOrdered size={16}/>调整顺序</Button>
            <Button variant="bare" disabled={!filtered.length} onClick={()=>openEdit('remove')}><Trash2 size={16}/>移除股票</Button>
            <hr/><Button variant="bare" onClick={()=>setMenu('columns')}><Columns3 size={16}/>显示列</Button></>:
            <fieldset><legend>{mobile?'右侧指标':'显示列'}</legend>{metrics.map(c=><label key={c}>
              <input type={mobile?'radio':'checkbox'} name={mobile?'watchlist-metric':undefined} checked={cols.includes(c)}
                onChange={e=>{const on=e.target.checked;setPrefs(old=>mobile?{...old,mobile:c}:{...old,desktop:metrics.filter(m=>m===c?on:old.desktop.includes(m))});}}/>{labels[c]}</label>)}</fieldset>}
          </div>}
        </div>
      </div>
      {!list && !error && <p role="status" className="wl-loading">正在读取自选…</p>}
      {list && <QuoteTable items={sorted(filtered,direction)} cols={cols} direction={direction} setDirection={setDirection} hold={id=>openEdit('order',id)} onOpen={onOpen}/>}
      {list && !filtered.length && <div className="wl-empty"><span><Star size={25} strokeWidth={1.5}/></span>
        <h3>{market==='all'?'还没有自选股':'还没有'+markets[market]+'自选'}</h3>
        <p>搜索名称或代码，添加你想关注的股票。</p>
        <Button size="small" onClick={focusSearch}><Search size={15}/>搜索股票</Button></div>}
    </div>
  </section>;
}
