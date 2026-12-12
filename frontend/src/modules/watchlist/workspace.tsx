import {useEffect, useRef, useState} from 'react';
import {deferredModule} from '../shared/lazy-module';
import {useRouter} from '../../navigation';
import {WatchlistPage} from './page-view';
import {newMemory,type ChartMemory} from '../stock-kline/model';
const opening=<p className="wl-loading" role="status">正在打开个股投研…</p>;
const ResearchPage=deferredModule(()=>import('../research/page-view').then(module=>({default:module.ResearchPage})),'个股投研',opening);
const StockKlinePage=deferredModule(()=>import('../stock-kline/page-view').then(module=>({default:module.StockKlinePage})),'个股行情',opening);

export function WatchlistWorkspace({researchId,preferQuotes=false}: {researchId?:string; preferQuotes?:boolean}) {
  const router=useRouter(),returnPosition=useRef<{y:number;focus:string}|null>(null);
  const [quotes,setQuotes]=useState(()=>new URLSearchParams(window.location.search).get('tab')==='quotes');
  const memory=useRef(new Map<string,ChartMemory>()),financial=useRef(new Map<string,{query:string;y:number}>());
  useEffect(()=>{const changed=()=>setQuotes(new URLSearchParams(window.location.search).get('tab')==='quotes');window.addEventListener('popstate',changed);return()=>window.removeEventListener('popstate',changed);},[]);
  function tab(target:'quotes'|'financials'|'calls'){
    if(!researchId)return;
    let query:URLSearchParams;
    if(target==='quotes'){
      financial.current.set(researchId,{query:window.location.search,y:window.scrollY});
      query=new URLSearchParams(window.location.search);query.set('tab','quotes');
    }else{
      query=new URLSearchParams(financial.current.get(researchId)?.query||window.location.search);query.set('tab',target);
    }
    window.history.pushState({...window.history.state,researchDepth:(window.history.state?.researchDepth||0)+1},'',window.location.pathname+'?'+query);
    window.dispatchEvent(new PopStateEvent('popstate'));
    requestAnimationFrame(()=>window.scrollTo({top:target==='quotes'?0:financial.current.get(researchId)?.y||0,behavior:'instant'}));
  }
  if(researchId&&!memory.current.has(researchId))memory.current.set(researchId,newMemory());
  useEffect(()=>{
    if (!researchId && returnPosition.current) {
      const saved=returnPosition.current;
      requestAnimationFrame(()=>{
        document.getElementById(saved.focus)?.focus({preventScroll:true});
        window.scrollTo({top:saved.y,behavior:'instant'});
      });
    }
  },[researchId]);
  function open(id:string,origin?:'search') {
    returnPosition.current={y:window.scrollY,focus:origin==='search'?'watchlist-stock-search':'watch-stock-'+id};
    const quotesFirst = preferQuotes && !/^(SH|SZ|BJ):/.test(id);
    router.push('/watchlist/'+encodeURIComponent(id)+'/research'+(quotesFirst?'?tab=quotes':''));
    window.history.replaceState({...window.history.state,researchFromWatchlist:true},'');
  }
  function back() {
    if(window.history.state?.researchFromWatchlist)window.history.go(-1-(window.history.state?.researchDepth||0));
    else router.push('/watchlist');
  }
  return <>
    <div hidden={!!researchId}><WatchlistPage active={!researchId} onOpen={open}/></div>
    {researchId&&(quotes?<StockKlinePage key={researchId} id={researchId} onBack={back} onResearch={tab} memory={memory.current.get(researchId)!}/>:<ResearchPage key={researchId} id={researchId} onBack={back} onQuotes={()=>tab('quotes')}/>)}
  </>;
}
