import {lazy, Suspense, useEffect, useRef} from 'react';
import {useRouter} from '../../navigation';
import {WatchlistPage} from './page-view';
const ResearchPage=lazy(()=>import('../research/page-view').then(module=>({default:module.ResearchPage})));

export function WatchlistWorkspace({researchId}: {researchId?:string}) {
  const router=useRouter(),returnPosition=useRef<{y:number;id:string}|null>(null);
  useEffect(()=>{
    if (!researchId && returnPosition.current) {
      const saved=returnPosition.current;
      requestAnimationFrame(()=>{
        document.getElementById('watch-stock-'+saved.id)?.focus({preventScroll:true});
        window.scrollTo({top:saved.y,behavior:'instant'});
      });
    }
  },[researchId]);
  function open(id:string) {
    returnPosition.current={y:window.scrollY,id};
    router.push('/watchlist/'+encodeURIComponent(id)+'/research');
    window.history.replaceState({...window.history.state,researchFromWatchlist:true},'');
  }
  function back() {
    if(window.history.state?.researchFromWatchlist)window.history.back();
    else router.push('/watchlist');
  }
  return <>
    <div hidden={!!researchId}><WatchlistPage active={!researchId} onOpen={open}/></div>
    {researchId&&<Suspense fallback={<p className="wl-loading" role="status">正在打开个股投研…</p>}>
      <ResearchPage key={researchId} id={researchId} onBack={back}/></Suspense>}
  </>;
}
