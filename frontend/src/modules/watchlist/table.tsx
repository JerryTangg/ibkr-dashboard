import {Fragment, useEffect, useRef} from 'react';
import {ArrowDown, ArrowUp, ArrowUpDown} from 'lucide-react';
import type {WatchItem} from '@backend/watchlist/types';
import type {LatestDisclosure} from '@backend/research/types';
import {Button} from '../shared/controls';
import {labels, venueName, type Metric} from './model';
import {DisclosureCell} from './disclosure-cell';
import {quoteState, formatQuoteAmount as amount, formatQuoteNumber} from './quote-presentation';

function Value({item,field}:{item:WatchItem;field:Metric|'last'}) {
  const raw=item.quote[field];
  const signed=field==='percent' || field==='change', compact=field==='volume' || field==='turnover';
  const sign=signed && raw!==null?Math.sign(Number(raw)):0;
  const unit=field==='volume'?'股':field==='percent'?'%':['turnover','last','previous'].includes(field)?item.currency:'';
  let shown=raw===null?'—':amount(raw.replace(/^-/,'') ,compact);
  if (raw!==null && field==='percent') shown=formatQuoteNumber(raw.replace(/^-/,''),2,Math.abs(Number(raw))>0 && Math.abs(Number(raw))<0.01?6:2);
  return <><span className={'wl-num '+(sign>0?'wl-up':sign<0?'wl-down':'')} title={raw===null?undefined:raw+' '+unit}>
    {sign>0?'+':sign<0?'−':''}{shown}{raw!==null && unit && <small className={field==='percent'?'wl-pct':''}>{unit}</small>}
    </span>{field==='last' && <small className="wl-quote-state">{quoteState(item.quote)}</small>}</>;
}
export function QuoteTable({items,cols,direction,setDirection,hold,onOpen,onQuote,showDisclosures,mobile,disclosures,retryDisclosure,disclosureDirection,sortDisclosures}:{items:WatchItem[];cols:Metric[];direction:number;
  setDirection:(n:number)=>void;hold:(id:string)=>void;onOpen?:(id:string)=>void;showDisclosures:boolean;mobile:boolean;
  onQuote:(id:string)=>void;
  disclosures:Record<string,LatestDisclosure>;retryDisclosure:(id:string)=>void;disclosureDirection:number;sortDisclosures:()=>void}) {
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined), start=useRef([0,0]);
  const cancel=()=>clearTimeout(timer.current);
  const held=useRef(false);
  useEffect(()=>cancel,[]);
  return <table className="wl-table"><thead><tr><th scope="col">股票</th><th scope="col">最新价</th>
    {cols.map(c=><th key={c} scope="col" aria-sort={c==='percent'?(direction===0?'none':direction<0?'descending':'ascending'):undefined}>
      {c==='percent'?<Button variant="bare" className="wl-sort" onClick={()=>setDirection(direction===0?-1:direction===-1?1:0)}>
        {labels[c]}{direction===0?<ArrowUpDown size={12}/>:direction<0?<ArrowDown size={12}/>:<ArrowUp size={12}/>}</Button>:labels[c]}</th>)}
    {showDisclosures&&!mobile&&<th scope="col" className="wl-disclosure-column" aria-sort={disclosureDirection===0?'none':disclosureDirection<0?'descending':'ascending'}>
      <Button variant="bare" className="wl-sort" onClick={sortDisclosures}>最近披露 {disclosureDirection===0?<ArrowUpDown size={12}/>:disclosureDirection<0?<ArrowDown size={12}/>:<ArrowUp size={12}/>}</Button></th>}
    </tr></thead><tbody>{items.map(item=><Fragment key={item.id}><tr className={(onOpen?'wl-clickable ':'')+(showDisclosures&&mobile?'wl-has-disclosure':'')}
      onClickCapture={e=>{if(held.current){e.preventDefault();e.stopPropagation();held.current=false;}}}
      onClick={e=>{if(onOpen && !e.metaKey && !e.ctrlKey && !e.shiftKey && !(e.target as Element).closest('a,button,input') && !window.getSelection()?.toString())onOpen(item.id);}}
      onTouchStart={e=>{cancel();held.current=false;if (direction || disclosureDirection || e.touches.length!==1 || (e.target as Element).closest('button,input')) return;
        start.current=[e.touches[0].clientX,e.touches[0].clientY];timer.current=setTimeout(()=>{held.current=true;hold(item.id);},500);}}
      onTouchMove={e=>{if (e.touches.length && Math.hypot(e.touches[0].clientX-start.current[0],e.touches[0].clientY-start.current[1])>8) cancel();}}
      onTouchEnd={cancel} onTouchCancel={cancel}>
      <th scope="row">{onOpen?<a id={'watch-stock-'+item.id} href={'/watchlist/'+encodeURIComponent(item.id)+'/research'} className="wl-identity"
        onClick={e=>{if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey){e.preventDefault();onOpen(item.id);}}}><strong title={item.name}>{item.name}</strong><small>{venueName(item)} · {item.code}</small></a>:
        <span className="wl-identity"><strong title={item.name}>{item.name}</strong><small>{venueName(item)} · {item.code}</small></span>}</th>
      <td><button type="button" id={'watch-quote-'+item.id} className="wl-quote-trigger" aria-label={`${item.name} ${item.code}，${item.quote.last===null?'暂无有效价格':item.quote.last+' '+item.currency}，${quoteState(item.quote)}${item.quote.last===null&&(item.quote.message||item.quote.latestAttempt?.message)?'，'+(item.quote.message||item.quote.latestAttempt?.message):''}，查看报价详情`} aria-haspopup="dialog"
        onClick={()=>onQuote(item.id)}><Value item={item} field="last"/></button></td>{cols.map(c=><td key={c}><Value item={item} field={c}/></td>)}
      {showDisclosures&&!mobile&&<td className="wl-disclosure-column"><DisclosureCell value={disclosures[item.id]} retry={()=>retryDisclosure(item.id)}/></td>}
    </tr>{showDisclosures&&mobile&&<tr className="wl-disclosure-row" onClick={e=>{
      if(onOpen&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!(e.target as Element).closest('a,button,input')&&!window.getSelection()?.toString())onOpen(item.id);
    }}><td colSpan={2+cols.length}><DisclosureCell value={disclosures[item.id]} retry={()=>retryDisclosure(item.id)}/></td></tr>}</Fragment>)}</tbody></table>;
}
