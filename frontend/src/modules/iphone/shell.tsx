import {useEffectEvent, useLayoutEffect, useRef} from 'react';
import {ArrowLeftRight, ChartNoAxesCombined, ChevronLeft, ChevronRight, Clock3, CloudOff, Database, FileChartColumn, LogOut, RefreshCw} from 'lucide-react';
import {useRouter} from '../../navigation';
import {date, type Tab} from '../shared/ui';
import {phoneBridge, phoneRoute, type PhoneTab} from './navigation';

export function usePhoneNavigation(tab:PhoneTab, blocked:boolean) {
  const bridge = phoneBridge(window);
  const {push} = useRouter();
  const pushPage = useEffectEvent(push);
  const origin = useRef<{height:number;top:number;tab:PhoneTab} | null>(null);
  useLayoutEffect(()=>{
    if (!bridge) return;
    if (blocked) {
      origin.current={height:window.innerHeight,top:window.scrollY,tab};
      return;
    }
    // The native bar resizes the viewport after the modal unmounts. Restore
    // against its final dimensions, before the user starts a new gesture.
    const previous=origin.current;
    origin.current=null;
    if (!previous || previous.tab!==tab) return;
    const stop=()=>{
      window.removeEventListener('resize',restore);
      window.removeEventListener('pointerdown',stop);
      window.removeEventListener('wheel',stop);
      window.removeEventListener('keydown',stop);
    };
    function restore() {
      if (!previous || window.innerHeight>previous.height) return;
      window.scrollTo({top:previous.top,behavior:'instant'});
      stop();
    }
    window.addEventListener('resize',restore);
    window.addEventListener('pointerdown',stop);
    window.addEventListener('wheel',stop);
    window.addEventListener('keydown',stop);
    restore();
    return stop;
  },[bridge,tab,blocked]);
  useLayoutEffect(() => {
    if (!bridge) return;
    let previous:PhoneTab|'hidden'|undefined;
    const update = () => {
      const next = blocked || document.hidden || document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')
        ? 'hidden' : tab;
      if (next !== previous) {bridge.postMessage(next); previous = next;}
    };
    function navigate(event:Event) {
      const path = phoneRoute((event as CustomEvent<unknown>).detail);
      if (!path || previous === 'hidden') return;
      if (location.pathname+location.search+location.hash === path) {
        window.scrollTo({top:0,behavior:'instant'});
        return;
      }
      pushPage(path);
    }
    const observer = new MutationObserver(update);
    observer.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-modal','hidden','open']});
    document.addEventListener('visibilitychange',update);
    window.addEventListener('fomo:navigate',navigate);
    update();
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange',update);
      window.removeEventListener('fomo:navigate',navigate);
    };
  },[bridge,tab,blocked]);
  useLayoutEffect(() => {
    if (!bridge) return;
    return () => bridge.postMessage('hidden');
  },[bridge]);
  return Boolean(bridge);
}

export function PhoneHeader({tab,title,analysis,asOf,chartReport,settingsBack}: {
  tab:Tab; title:string; analysis:boolean; asOf?:string; chartReport:boolean; settingsBack:string|null;
}) {
  const router = useRouter();
  if (tab==='cash-transactions' || chartReport) return <h1 className="sr-only">{title}</h1>;
  const back = settingsBack || (analysis ? '/' : tab === 'data' || tab === 'reports' ? '/more' : null);
  const home = tab === 'overview' && !analysis;
  return <header className="phone-head">
    {back && <button aria-label={settingsBack?'返回报表':analysis?'返回总览':'返回更多'} onClick={()=>router.push(back)}><ChevronLeft/></button>}
    {home ? <div className="phone-overview-title">
      <h1 className="sr-only">{title}</h1>
      {asOf && <time className="phone-asof">日终 · {date(asOf)}</time>}
    </div>
      : <h1>{analysis ? '收益分析' : title}</h1>}
    {home && <button aria-label="查看收益分析与基准对比" onClick={()=>router.push('/?view=analysis')}><ChartNoAxesCombined size={21}/>分析</button>}
  </header>;
}

export function PhoneReadFailure({message,busy,retry}:{message:string;busy:boolean;retry:()=>void}) {
  const timedOut = message.includes('超时');
  const Icon = timedOut ? Clock3 : CloudOff;
  return <section className="phone-read-failure" aria-labelledby="read-title">
    <Icon size={33} strokeWidth={1.8} aria-hidden="true"/>
    <h2 id="read-title">{timedOut ? '读取超时' : '数据暂不可用'}</h2>
    <p role="alert">{timedOut ? '未能获取最新数据，请检查网络后重试。' : message}</p>
    <button type="button" disabled={busy} onClick={retry}>
      <RefreshCw size={17} className={busy ? 'spin' : ''} aria-hidden="true"/>{busy?'正在读取…':'重新读取'}
    </button>
  </section>;
}

export function PhoneMore() {
  const router = useRouter();
  return <div className="phone-menu">
    <section aria-label="账户工具">
      {([
        [FileChartColumn,'账户报表','/reports'],
        [ArrowLeftRight,'资金流水','/cash/transactions?from=more'],
        [Database,'数据与连接','/data'],
      ] as const).map(([Icon,label,path])=><button key={path} onClick={()=>router.push(path)}>
        <Icon size={21}/>{label}<ChevronRight size={18}/>
      </button>)}
    </section>
    <a href="/signout-with-chatgpt?return_to=/" target="_top"><LogOut size={20}/>退出登录</a>
  </div>;
}
