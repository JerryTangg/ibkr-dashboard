import {useEffect, useRef} from 'react';
import {ArrowDown, ArrowUp, ArrowUpDown} from 'lucide-react';
import type {WatchItem, WatchQuote} from '@backend/watchlist/types';
import {Button} from '../shared/controls';
import {labels, venueName, type Metric} from './model';

const statusLabel:Record<WatchQuote['status'],string> = {
  snapshot:'', stale:'上次报价', delayed:'延迟', pending:'待报价', unavailable:'行情暂不可用', denied:'暂无行情权限',
};
const number=(n:number,min=0,max=2)=>n.toLocaleString('en-US',{minimumFractionDigits:min,maximumFractionDigits:max});
function amount(raw:string,compact:boolean) {
  const value=Number(raw);
  if (compact && value>=1e8) return number(value/1e8)+'亿';
  if (compact && value>=1e4) return number(value/1e4)+'万';
  const decimals=raw.split('.')[1]?.length || 0;
  return number(value,compact?0:2,Math.max(2,Math.min(12,decimals)));
}
function Value({item,field}:{item:WatchItem;field:Metric|'last'}) {
  const raw=item.quote[field];
  const signed=field==='percent' || field==='change', compact=field==='volume' || field==='turnover';
  const sign=signed && raw!==null?Math.sign(Number(raw)):0;
  const unit=field==='volume'?'股':field==='percent'?'%':['turnover','last','previous'].includes(field)?item.currency:'';
  let shown=raw===null?'—':amount(raw.replace(/^-/,'') ,compact);
  if (raw!==null && field==='percent') shown=number(Math.abs(Number(raw)),2,Math.abs(Number(raw))>0 && Math.abs(Number(raw))<0.01?6:2);
  return <><span className={'wl-num '+(sign>0?'wl-up':sign<0?'wl-down':'')} title={raw===null?undefined:raw+' '+unit}>
    {sign>0?'+':sign<0?'−':''}{shown}{raw!==null && unit && <small className={field==='percent'?'wl-pct':''}>{unit}</small>}
    </span>{field==='last' && statusLabel[item.quote.status] && <small className="wl-quote-state">{statusLabel[item.quote.status]}</small>}</>;
}
export function QuoteTable({items,cols,direction,setDirection,hold,onOpen}:{items:WatchItem[];cols:Metric[];direction:number;
  setDirection:(n:number)=>void;hold:(id:string)=>void;onOpen?:(id:string)=>void}) {
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined), start=useRef([0,0]);
  const cancel=()=>clearTimeout(timer.current);
  const held=useRef(false);
  useEffect(()=>cancel,[]);
  return <table className="wl-table"><thead><tr><th scope="col">股票</th><th scope="col">最新价</th>
    {cols.map(c=><th key={c} scope="col" aria-sort={c==='percent'?(direction===0?'none':direction<0?'descending':'ascending'):undefined}>
      {c==='percent'?<Button variant="bare" className="wl-sort" onClick={()=>setDirection(direction===0?-1:direction===-1?1:0)}>
        {labels[c]}{direction===0?<ArrowUpDown size={12}/>:direction<0?<ArrowDown size={12}/>:<ArrowUp size={12}/>}</Button>:labels[c]}</th>)}
    </tr></thead><tbody>{items.map(item=><tr key={item.id} className={onOpen?'wl-clickable':''}
      onClickCapture={e=>{if(held.current){e.preventDefault();e.stopPropagation();held.current=false;}}}
      onClick={e=>{if(onOpen && !e.metaKey && !e.ctrlKey && !e.shiftKey && !(e.target as Element).closest('a,button,input') && !window.getSelection()?.toString())onOpen(item.id);}}
      onTouchStart={e=>{cancel();held.current=false;if (direction || e.touches.length!==1) return;
        start.current=[e.touches[0].clientX,e.touches[0].clientY];timer.current=setTimeout(()=>{held.current=true;hold(item.id);},500);}}
      onTouchMove={e=>{if (e.touches.length && Math.hypot(e.touches[0].clientX-start.current[0],e.touches[0].clientY-start.current[1])>8) cancel();}}
      onTouchEnd={cancel} onTouchCancel={cancel}>
      <th scope="row">{onOpen?<a id={'watch-stock-'+item.id} href={'/watchlist/'+encodeURIComponent(item.id)+'/research'} className="wl-identity"
        onClick={e=>{if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey){e.preventDefault();onOpen(item.id);}}}><strong title={item.name}>{item.name}</strong><small>{venueName(item)} · {item.code}</small></a>:
        <span className="wl-identity"><strong title={item.name}>{item.name}</strong><small>{venueName(item)} · {item.code}</small></span>}</th>
      <td><Value item={item} field="last"/></td>{cols.map(c=><td key={c}><Value item={item} field={c}/></td>)}
    </tr>)}</tbody></table>;
}
