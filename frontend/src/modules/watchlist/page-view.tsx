import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Columns3, ListOrdered, MoreHorizontal, Search, Star, Trash2} from 'lucide-react';
import type {WatchList, WatchQuote} from '@backend/watchlist/types';
import {Button} from '../shared/controls';
import {defaults, labels, markets, metrics, request, sorted, visible, type Filter, type Metric} from './model';
import {ListEditor, type Edit} from './editor';
import {StockSearch} from './search';
import {QuoteTable} from './table';
import {QuoteDetail} from './quote-detail';
import {sortDisclosures, useDisclosures} from './disclosures';
import {createQuoteClock} from './quote-clock';
import './watchlist.css';

function preferences() {
  try {
    const value=JSON.parse(localStorage.getItem('fomo.watchlist.columns') || '{}');
    return {desktop:Array.isArray(value.desktop)?metrics.filter(m=>value.desktop.includes(m)):defaults,
      mobile:metrics.includes(value.mobile)?value.mobile as Metric:'percent' as Metric,disclosures:value.disclosures===true};
  } catch {return {desktop:defaults,mobile:'percent' as Metric,disclosures:false};}
}
export function WatchlistPage({onOpen,active=true}: {onOpen?:(id:string,origin?:'search')=>void;active?:boolean}) {
  const [list,setList]=useState<WatchList|null>(null), [error,setError]=useState(''), [message,setMessage]=useState('');
  const [market,setMarket]=useState<Filter>('all'), [direction,setDirection]=useState(0);
  const [disclosureDirection,setDisclosureDirection]=useState(0),[sort,setSort]=useState<'quotes'|'disclosures'>('quotes');
  const [prefs,setPrefs]=useState(preferences), [mobile,setMobile]=useState(()=>window.matchMedia('(max-width: 760px)').matches);
  const [menu,setMenu]=useState<null|'actions'|'columns'>(null), [edit,setEdit]=useState<Edit|null>(null);
  const [quoteId,setQuoteId]=useState<string|null>(null),[quoteLoading,setQuoteLoading]=useState(false);
  const quoteRequest=useRef<AbortController|null>(null);
  const menuRoot=useRef<HTMLDivElement>(null), trigger=useRef<HTMLButtonElement>(null);
  const generation=useRef(0), host=useRef<HTMLElement>(null);
  const clock=useRef<ReturnType<typeof createQuoteClock> | null>(null);clock.current??=createQuoteClock();
  const accept=useCallback((value:WatchList)=>{
    setList(clock.current!.accept(value));setError('');
  },[]);
  useEffect(()=>{
    if(!active)return;
    const delay=clock.current!.nextDelay();if(!Number.isFinite(delay))return;
    const timer=setTimeout(()=>setList(clock.current!.render()),Math.max(1,delay));return()=>clearTimeout(timer);
  },[list,active]);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const ticket=++generation.current;
    try {const result=await request<WatchList>('watchlist',{signal});
      if (!signal?.aborted) {
        if (ticket===generation.current) accept(result);
        else {
          const denied=result.items.find(item=>item.quote.availabilityCode==='LICENSE_UNCONFIRMED');
          if (denied) setList(clock.current!.revoke(denied.quote));
        }
      }}
    catch(e) {if(ticket===generation.current && !signal?.aborted) setError((e as Error).message);throw e;}
  },[accept]);
  useEffect(()=>{
    if (edit || !active) return;
    const controller=new AbortController();
    const read=()=>{if(!document.hidden) void refresh(AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])).catch(()=>{});};
    const visible=()=>{setList(clock.current!.expire());read();};
    setList(clock.current!.expire());
    read(); const timer=setInterval(read,30000);
    document.addEventListener('visibilitychange',visible);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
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
  const quoted=quoteId ? all.find(i=>i.id===quoteId) : undefined;
  useEffect(()=>{if(!active || (quoteId && !quoted))setQuoteId(null);},[active,quoteId,quoted]);
  useEffect(()=>{setQuoteLoading(false);return()=>quoteRequest.current?.abort();},[quoteId,active]);
  const disclosures=useDisclosures(all.map(i=>i.id),active&&prefs.disclosures&&!edit);
  const display=sort==='disclosures'&&prefs.disclosures?sortDisclosures(filtered,disclosures.data,disclosureDirection):sorted(filtered,direction);
  function sortDisclosure() {setSort('disclosures');setDisclosureDirection(old=>old===0?-1:old===-1?1:0);}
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
      {!edit && <StockSearch list={list} accept={accept} announce={setMessage} onOpen={onOpen}/>}
    </div>
    {error && <div role="alert" className="wl-error">{error} <Button variant="ghost" size="small" onClick={()=>void refresh().catch(()=>{})}>重新读取</Button></div>}
    {edit && <ListEditor edit={edit} market={market} close={closeEdit}
      saved={value=>{accept(value);closeEdit();setMessage('自选名单已保存');}} reload={async()=>{await refresh();closeEdit();}}/>}
    <div hidden={!!edit}>
      <div className="wl-bar"><h2>自选行情</h2><span className="wl-feedback" role="status">{message}</span>
        {mobile&&prefs.disclosures&&<Button variant="bare" size="small" className="wl-mobile-disclosure-sort" onClick={sortDisclosure}
          aria-label={'披露日排序，'+(sort!=='disclosures'||!disclosureDirection?'自选原顺序':disclosureDirection<0?'最近在前':'最早在前')}>披露日 {sort==='disclosures'&&disclosureDirection?(disclosureDirection<0?'↓':'↑'):''}</Button>}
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
                onChange={e=>{const on=e.target.checked;setPrefs(old=>mobile?{...old,mobile:c}:{...old,desktop:metrics.filter(m=>m===c?on:old.desktop.includes(m))});}}/>{labels[c]}</label>)}
              <hr/><label><input type="checkbox" checked={prefs.disclosures} onChange={e=>{const on=e.target.checked;
                setPrefs(old=>({...old,disclosures:on}));if(!on){setSort('quotes');setDisclosureDirection(0);}}}/>最近披露</label></fieldset>}
          </div>}
        </div>
      </div>
      {!list && !error && <p role="status" className="wl-loading">正在读取自选…</p>}
      {list && <QuoteTable items={display} cols={cols} direction={sort==='quotes'?direction:0} setDirection={value=>{setSort('quotes');setDirection(value);}}
        hold={id=>openEdit('order',id)} onOpen={onOpen} onQuote={setQuoteId} showDisclosures={prefs.disclosures} mobile={mobile}
        disclosures={disclosures.data} retryDisclosure={disclosures.retry} disclosureDirection={sort==='disclosures'?disclosureDirection:0} sortDisclosures={sortDisclosure}/>}
      {list&&filtered.length>0&&<p className="wl-count">共 {filtered.length} 只股票</p>}
      {list && !filtered.length && <div className="wl-empty"><span><Star size={25} strokeWidth={1.5}/></span>
        <h3>{market==='all'?'还没有自选股':'还没有'+markets[market]+'自选'}</h3>
        <p>搜索名称或代码，添加你想关注的股票。</p>
        <Button size="small" onClick={focusSearch}><Search size={15}/>搜索股票</Button></div>}
    </div>
    {active&&quoted&&<QuoteDetail item={quoted} close={()=>setQuoteId(null)} loading={quoteLoading} error={error}
      reload={()=>{quoteRequest.current?.abort();const controller=new AbortController();quoteRequest.current=controller;setQuoteLoading(true);
        void request<{quote?:WatchQuote}>('stock-quote?listingId='+encodeURIComponent(quoted.id),{signal:controller.signal}).then(result=>{
          if(controller.signal.aborted)return;
          if(result.quote?.availabilityCode==='LICENSE_UNCONFIRMED')setList(clock.current!.revoke(result.quote));
          return refresh(controller.signal);
        })
          .catch(e=>{if(!controller.signal.aborted)setError((e as Error).message);}).finally(()=>{if(!controller.signal.aborted)setQuoteLoading(false);});}}/>}
  </section>;
}
