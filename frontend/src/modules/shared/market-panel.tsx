'use client';
import {Button} from './controls';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Activity,RefreshCw,Radio,WifiOff} from 'lucide-react';
import type {MarketView,LivePosition} from '@backend/market';
import type {Row} from '@backend/accounting';
import {money,signed,color,date,company} from './ui';
import {beijingTime as time} from './time';
import {marketAvailability} from './market-presentation';

const labels:Record<LivePosition['status'],string>={live:'实时',closed:'休市参考',frozen:'冻结行情',delayed:'延迟行情',stale:'报价过期',missing:'暂无报价',disconnected:'连接中断',unknown:'状态未确认'};
export function useMarket(snapshotId:string|undefined){
  const inFlight=useRef(false);
  const [view,setView]=useState<MarketView|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[now,setNow]=useState(Date.now());
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    if(!snapshotId||inFlight.current)return;inFlight.current=true;setBusy(true);
    try{const timeout=AbortSignal.timeout(12000);const requestSignal=signal?AbortSignal.any([signal,timeout]):timeout;const response=await fetch('/api/v1/market',{cache:'no-store',signal:requestSignal});if(!response.ok)throw Error(response.status===401?'会话已过期':'行情服务暂时无法读取');const next=await response.json() as MarketView|null;
      if(next&&next.snapshotId!==snapshotId)throw Error('持仓快照已更新，请刷新账本');setView(next);setError('');
    }catch(e){if((e as Error).name!=='AbortError')setError((e as Error).name==='TimeoutError'?'行情请求超时，请检查连接后重试':(e as Error).message);}finally{inFlight.current=false;setBusy(false);setNow(Date.now());}
  },[snapshotId]);
  useEffect(()=>{const abort=new AbortController();void refresh(abort.signal);const timer=setInterval(()=>{setNow(Date.now());if(document.visibilityState==='visible')void refresh(abort.signal);},5000);const onVisible=()=>{if(document.visibilityState==='visible')void refresh(abort.signal);};document.addEventListener('visibilitychange',onVisible);return()=>{abort.abort();clearInterval(timer);document.removeEventListener('visibilitychange',onVisible);};},[refresh]);
  return {view:view?.snapshotId===snapshotId?view:null,error,busy,now,refresh:()=>void refresh()};
}
export type MarketState=ReturnType<typeof useMarket>;
export function MarketConnectionStatus({market}:{market:MarketState}){
  const {view,error,now}=market;
  const {state}=marketAvailability(view,error,now);
  const label=({unavailable:'行情状态暂不可用',waiting:'行情连接中',offline:'行情未连接',online:'行情已连接',partial:'行情部分连接'})[state];
  const at=view?.collectedAt||null;
  return <div className={`market-connection ${state}`} role="status" aria-label="行情连接状态" title={error||'同步时间为采集器最近更新时间，各持仓报价时间见行情明细；北京时间'}>
    <span className="connection-label"><span className="status-dot" aria-hidden="true"/>{label}</span>
    <span className="connection-updated">最近同步 <time dateTime={at||undefined}>{time(at)}</time><span className="connection-zone"> · 北京时间</span></span>
  </div>;
}
export function MarketPanel({market,compact=false,optionsOnly=false,onDetail}:{market:MarketState;compact?:boolean;optionsOnly?:boolean;onDetail?:(r:Row)=>void}){
  const {view,error,busy,now,refresh}=market;
  const {stale:aged,usable:connected}=marketAvailability(view,error,now);
  const positions=view?.positions.filter(p=>!optionsOnly||p.assetCategory==='OPT')||[];
  const covered=connected?positions.filter(p=>p.unrealized!==null).length:0;
  return <section id="market-connection" className="panel market-panel" aria-label="行情与持仓估值">
    <div className="panel-heading"><div><h2><Activity size={17}/>行情与持仓估值 <span className={`market-pill ${connected?'connected':''}`}>{connected?'采集器在线':'采集器未连接'}</span></h2><p>{view?`基于 ${date(view.positionDate)} 的持仓与 FIFO 成本 · 价格每 10 秒同步`:'正在读取行情连接状态'}</p></div><Button variant="ghost" onClick={refresh} disabled={busy} aria-label="刷新行情">{busy?<RefreshCw size={15} className="spin"/>:<RefreshCw size={15}/>}刷新</Button></div>
    <div className="market-sources">{(['futu','ibkr'] as const).map(provider=>{const p=view?.providers[provider],ok=connected&&p?.connected;return <div key={provider}><span className={`market-source-icon ${ok?'connected':''}`}>{ok?<Radio size={15}/>:<WifiOff size={15}/>}</span><div><strong>{provider==='futu'?'富途 · 股票、港股期权':'IBKR · 美股期权'}</strong><span>{!view?'等待连接状态':!connected?(error||aged?'状态未确认，请重新读取':'采集器未连接，无法确认网关状态'):p?.message||'等待本机网关连接'}</span></div></div>;})}<span className="market-heartbeat">最近同步 {time(view?.collectedAt||null)}<small>北京时间 · 报价覆盖 {covered}/{positions.length}</small></span></div>
    {(error||aged)&&<div className="market-warning" role="status">{error||'页面未取得最新行情，显示最后收到的价格；盈亏暂停更新。'}</div>}
    {view&&(!connected||!Object.values(view.providers).some(p=>p.connected))&&<p className="market-recovery">行情需要本机采集器以及已登录的富途 OpenD / IB Gateway。连接恢复后自动更新；日终账本仍可查看。</p>}
    {!optionsOnly&&view&&<div className="market-totals">{view.summary.map(s=><div key={s.currency}><span>{s.currency} 持仓参考盈亏</span><strong className={connected&&s.unrealized!==null?color(s.unrealized):''}>{connected&&s.unrealized!==null?signed(s.unrealized):'—'}</strong><small>{connected&&s.covered===s.total?'全部持仓已取得参考报价':`已覆盖 ${connected?s.covered:0}/${s.total}，完整合计暂不计算`}{connected&&s.covered<s.total&&s.partialUnrealized!==null?` · 已覆盖部分 ${signed(s.partialUnrealized)}`:''}</small></div>)}</div>}
    {!compact&&<div className="table-scroll"><table className="live-table"><thead><tr><th>持仓 / 来源</th><th>参考价格</th><th>买一 / 卖一</th><th>持仓浮动盈亏</th><th>较报表估值变动</th><th>报价时间 / 状态</th></tr></thead><tbody>{positions.map(p=><tr key={p.conid} onClick={()=>onDetail?.(p as unknown as Row)} tabIndex={onDetail?0:undefined} onKeyDown={e=>{if(e.key==='Enter')onDetail?.(p as unknown as Row);}}><td><strong>{p.assetCategory==='OPT'?`${p.underlyingSymbol} ${p.strike} ${p.putCall==='P'?'PUT':'CALL'}`:p.symbol}</strong><small>{p.assetCategory==='OPT'?`${date(p.expiry)} · ×${p.multiplier}`:company(p.symbol)} · {p.provider==='futu'?'富途':'IBKR'}</small></td><td><strong>{p.price!==null?money(p.price,4):'—'}</strong><small>{p.currency} · {p.method==='midpoint'?'买卖中间价':p.method==='last'?'最近成交价':'等待报价'}</small></td><td>{p.bid!==null?money(p.bid,4):'—'} / {p.ask!==null?money(p.ask,4):'—'}<small>{p.bid===null||p.ask===null?'买卖盘不完整':'仅供估值参考'}</small></td><td className={connected&&p.unrealized!==null?color(p.unrealized):''}>{connected&&p.unrealized!==null?signed(p.unrealized):'—'}<small>{p.currency}</small></td><td className={connected&&p.changeFromReport!==null?color(p.changeFromReport):''}>{connected&&p.changeFromReport!==null?signed(p.changeFromReport):'—'}<small>{p.currency} · 数量保持报表口径</small></td><td><span className={`market-pill ${p.status==='live'&&connected?'connected':''}`}>{!connected?'状态未确认':labels[p.status]}</span><small>{time(p.priceAt)}{p.timeBasis==='received'?' · 接收时间':''}</small>{p.message&&<small className="market-row-error">{p.message}</small>}</td></tr>)}</tbody></table>{!positions.length&&<div className="market-empty">等待本机行情采集器；现有日终账本继续可用。</div>}</div>}
    <div className="market-footnote">持仓浮动盈亏 = 报价 × 报表持仓数量 × 合约乘数 − FIFO 成本。买卖盘缺失时使用有时间戳的最近成交价；过期、断线或无权限时暂停盈亏计算。休市与冻结行情显示为参考值。新成交须在 IBKR 账本同步后计入。</div>
  </section>;
}
