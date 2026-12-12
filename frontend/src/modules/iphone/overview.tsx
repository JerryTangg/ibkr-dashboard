import {useState} from 'react';
import {Building2, ChevronDown, ChevronRight, Eye, EyeOff} from 'lucide-react';
import type {Row} from '@backend/accounting';
import type {OverviewData} from '@backend/ledger-view-types';
import type {PageReader} from '../data/page-reader';
import {signed, color} from '../shared/ui';
import {displaySymbol} from '../positions/presentation';
import {NavCurve} from './curve';
import {StockAllocation} from './allocation';
import {isAmount, leadingStocks, navShare, usd} from './balances';
import apple from './marks/apple.svg?inline';
import microsoft from './marks/microsoft-icon.svg?inline';
import './overview.css';

interface Props {
  data:OverviewData;
  reader:PageReader;
  onChanged:()=>Promise<void>;
  onDetail:(row:Row)=>void;
  onPositions:()=>void;
}

// Local brand marks only. Never send a user's holdings to a logo lookup service.
function StockMark({symbol,currency}:Row) {
  const mark = currency==='USD' && (symbol==='AAPL' ? apple : symbol==='MSFT' ? microsoft : null);
  return mark ? <img src={mark} alt="" width="28" height="28" className={mark===apple?'phone-apple':undefined}/>
    : <Building2 size={26} strokeWidth={1.65} aria-hidden="true"/>;
}

function Leaders({data,onDetail,onPositions}:Pick<Props,'data'|'onDetail'|'onPositions'>) {
  const stocks = leadingStocks(data);
  return <section className="phone-leaders" aria-labelledby="phone-leaders-title">
    <h2 id="phone-leaders-title"><button onClick={onPositions} aria-label="主要持仓，查看全部持仓">
      主要持仓<small>市值 / 未实现盈亏 · USD</small><ChevronRight size={21} aria-hidden="true"/>
    </button></h2>
    {stocks.length ? stocks.map(({position:p,profit})=>
      <button className="phone-security" key={p.conid} onClick={()=>onDetail(p)}>
        <StockMark symbol={p.symbol} currency={p.currency}/>
        <span className="phone-company"><b>{displaySymbol(p)}</b><small>{p.description}</small></span>
        <span className="phone-values"><span className="sr-only">市值 USD </span>{usd(p.baseValue)}
          <small className={profit==null?'':color(profit)}><span className="sr-only">未实现盈亏 USD </span>{usd(profit,true)}</small>
        </span>
      </button>
    ) : <p>暂无可展示的股票或 ETF 持仓</p>}
  </section>;
}

function AccountBreakdown({data}:{data:OverviewData}) {
  const summary = data.allocation;
  const current = summary?.date===data.latest.date;
  return <details className="phone-breakdown">
    <summary>账户分布<ChevronDown size={20} aria-hidden="true"/></summary>
    {!current || summary.mode==='unavailable' ?
      <p>{current && summary.issue || '账户分布暂不可用'}</p> :
      <>
        <div className="phone-account-row"><span>项目</span><span>市值 · USD</span><span>占净资产</span></div>
        {summary.items.map(item=><div key={item.id} className="phone-account-row">
          <span>{item.label}</span><span>{usd(item.value)}</span>
          <span>{navShare(item.weight)}</span>
        </div>)}
        {summary.issue && <p>{summary.issue}</p>}
      </>}
  </details>;
}

function Balance({value}:{value:string}) {
  const dot = value.indexOf('.');
  return <strong className="phone-balance" style={{fontSize:'min(54px, '+Math.max(6,Math.min(13.35,147/value.length))+'vw)'}}>
    {dot<0 ? value : <>{value.slice(0,dot)}<span>{value.slice(dot)}</span></>}
  </strong>;
}

export function PhoneOverview({data, reader, onChanged, onDetail, onPositions}:Props) {
  const [hidden, setHidden] = useState(()=>{
    try {return sessionStorage.getItem('fomo.hide-overview')==='1';} catch {return false;}
  });
  function toggle() {
    setHidden(!hidden);
    try {sessionStorage.setItem('fomo.hide-overview',hidden?'0':'1');} catch { /* Private browsing may disallow storage. */ }
  }
  const {latest, performance}=data;
  const profit = isAmount(performance?.periodProfit) ? performance.periodProfit : null;
  const twr = isAmount(latest.cumulativeTwr) ? latest.cumulativeTwr : null;
  return <div className="phone-overview">
    <section className="phone-hero" aria-label="账户表现">
      <div className="phone-caption">
        <h2>净资产 · USD</h2>
        <button aria-label={hidden?'显示总览金额':'隐藏总览金额'} onClick={toggle}>
          {hidden?<EyeOff size={19}/>:<Eye size={19}/>}
        </button>
      </div>
      <Balance value={hidden?'••••••':usd(latest.nav)}/>
      <dl className="phone-performance">
        <div><dt>累计收益</dt><dd className={hidden||profit==null?'':color(profit)}>
          {hidden?'••••':usd(profit,true)}</dd></div>
        <div><dt><abbr title="累计时间加权收益率">TWR</abbr></dt><dd className={hidden||twr==null?'':color(twr)}>
          {hidden?'••••':twr==null?'—':signed(twr)+'%'}</dd></div>
      </dl>
    </section>
    {!hidden && <>
      <NavCurve snapshot={data.snapshotId}/>
      <Leaders data={data} onDetail={onDetail} onPositions={onPositions}/>
      <StockAllocation data={data} reader={reader} onChanged={onChanged} onDetail={onDetail}/>
      <AccountBreakdown data={data}/>
    </>}
  </div>;
}
