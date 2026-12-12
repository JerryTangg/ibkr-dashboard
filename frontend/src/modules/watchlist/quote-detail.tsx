import {useEffect, useRef} from 'react';
import {X} from 'lucide-react';
import type {WatchItem} from '@backend/watchlist/types';
import {Button} from '../shared/controls';
import {formatQuoteAmount, formatQuoteNumber, formatQuotePercent, quoteSourceTime, quoteState, quoteTime, quoteTimezone} from './quote-presentation';
import {venueName} from './model';

export function QuoteDetail({item,close,reload,loading,error}:{item:WatchItem;close:()=>void;reload:()=>void;loading:boolean;error:string}) {
  const dialog=useRef<HTMLDialogElement>(null),closeRef=useRef(close);
  closeRef.current=close;
  useEffect(()=>{
    const target=dialog.current!,previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    target.showModal();
    const overflow=document.body.style.overflow;document.body.style.overflow='hidden';
    return ()=>{target.close();document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus({preventScroll:true});};
  },[]);
  const q=item.quote,timezone=quoteTimezone(item,q),sourceAt=quoteSourceTime(q);
  const failure=q.latestAttempt && !['ok','success'].includes(q.latestAttempt.status) ? q.latestAttempt : null;
  const phase={trading:'交易中',lunch:'午间休市',closed:'已收盘',halted:'停牌',unknown:'待核实'}[q.marketPhase||'unknown'];
  return <dialog ref={dialog} className="wl-quote-dialog" aria-labelledby="wl-quote-title" data-quote-version={q.version||undefined}
    onCancel={e=>{e.preventDefault();closeRef.current();}} onClick={e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeRef.current();}}}>
    <div className="wl-quote-heading"><div><h2 id="wl-quote-title">{item.name} · 报价详情</h2><p>{venueName(item)} {item.code} · {item.currency}</p></div>
      <Button variant="ghost" size="icon" aria-label="关闭报价详情" onClick={close}><X size={20}/></Button></div>
    <div className="wl-quote-price"><strong title={q.last??undefined}>{q.last===null?'—':formatQuoteAmount(q.last,false)}<small>{item.currency}</small></strong><span>{quoteState(q)}</span></div>
    <dl className="wl-quote-facts">
      <div><dt>来源</dt><dd>{q.sourceLabel || q.provider || (q.last===null?'尚无有效报价':'历史快照 · 来源待核实')}</dd></div>
      <div><dt>市场状态</dt><dd>{phase}</dd></div>
      <div><dt>{q.timeBasis==='historical'?'历史报价时间':'来源报价时间'}</dt><dd>{quoteTime(sourceAt,timezone)}</dd></div>
      <div><dt>本站接收时间</dt><dd>{quoteTime(q.receivedAt || (q.timeBasis==='received'?q.at:null),timezone)}</dd></div>
      <div><dt>时区</dt><dd>{timezone}</dd></div>
      <div><dt>交易日</dt><dd>{q.tradingDate || '待核实'}</dd></div>
      <div><dt>可比昨收</dt><dd title={q.previous??undefined}>{q.previous===null?'—':`${formatQuoteAmount(q.previous,false)} ${item.currency}`}</dd></div>
      <div><dt>涨跌</dt><dd title={[q.change,q.percent===null?null:q.percent+'%'].filter(x=>x!==null).join(' / ')}>{q.change===null?'—':`${Number(q.change)>0?'+':''}${formatQuoteAmount(q.change,false)} ${item.currency}`}{q.percent!==null&&` (${Number(q.percent)>0?'+':''}${formatQuotePercent(q.percent)}%)`}</dd></div>
      <div><dt>成交股数</dt><dd title={q.volume??undefined}>{q.volume===null?'—':`${formatQuoteNumber(q.volume,0,0)} 股`}</dd></div>
      <div><dt>成交额</dt><dd title={q.turnover??undefined}>{q.turnover===null?'—':`${formatQuoteAmount(q.turnover,false)} ${item.currency}`}</dd></div>
    </dl>
    {q.timeBasis==='received'&&<p className="wl-quote-note">来源未提供可靠报价时刻；本站接收时间不代表成交时间。</p>}
    {q.message&&<p className="wl-quote-note">{q.message}</p>}
    {q.sourceChanged&&<p className="wl-quote-note">来源已切换，请按本次来源与时间核对。</p>}
    {q.latestAttempt&&<div className={'wl-quote-attempt '+(failure?'wl-quote-failure':'')}>
      <strong>{failure?'最近取价未成功':'最近取价成功'}</strong><span>{quoteTime(q.latestAttempt.at,timezone)}</span>
      {failure&&<p>{failure.message || failure.code || '来源暂不可用'}{q.last!==null?'，保留上次有效报价。':''}</p>}
    </div>}
    {error&&<p role="alert" className="wl-quote-note">{error}</p>}
    <div className="wl-quote-actions"><Button variant="ghost" size="small" disabled={loading} onClick={reload}>{loading?'读取中…':'刷新报价'}</Button><Button size="small" onClick={close}>返回自选</Button></div>
  </dialog>;
}
