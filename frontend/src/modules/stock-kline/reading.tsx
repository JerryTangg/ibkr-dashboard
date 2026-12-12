import {ChevronLeft,ChevronRight,Crosshair,LockKeyhole} from 'lucide-react';
import type {Interval} from '@backend/stock-kline/types';
import {Button} from '../shared/controls';
import {candleTone,displayPrice,shares,slotLabel,type TimelineSlot} from './model';

export function Reading({slot,interval,zone,zoneName,mode,state,indicators,averages,precision,onPrevious,onNext,onValid,onLatest,message,location,targetDate}:{
  slot:TimelineSlot|null;interval:Interval;zone:string;zoneName:string;mode:'回看'|'临时查看'|'跟随最新';state:string;indicators:number[];averages:Map<number,string|null>;precision:number;
  onPrevious:(()=>void)|null;onNext:(()=>void)|null;onValid:(()=>void)|null;onLatest:()=>void;message?:string;location?:string;targetDate?:string;
}) {
  const bar=slot?.bar;
  return <div className={'kline-reading'+(precision>5?' has-fine-price':'')} data-kind={slot?.kind||'uncovered'} data-key={slot?.key||''}>
    <div className="kline-reading-title"><span className="kline-mode">{mode==='回看'&&<LockKeyhole size={13}/>} {mode}</span><strong>{slot?slotLabel(slot,interval,zone):state==='正在定位'?'正在定位':'观察时段未覆盖'}</strong><span className={'kline-bar-state'+(!bar?' is-gap':'')}>{state}</span>
      <span className="kline-reading-date">{slot?.tradingDate||targetDate} · {zoneName}</span>{location&&<small>{location}</small>}</div>
    {message&&<p className="kline-reading-message">{message}</p>}
    <dl>{(['open','high','low','close'] as const).map((field,i)=><div key={field}><dt>{['开','高','低','收'][i]}</dt><dd className={field==='close'&&bar?candleTone(bar):''}>{displayPrice(bar?.[field],precision)}</dd></div>)}</dl>
    <div className="kline-reading-values"><span>成交量 <b>{shares(bar?.volumeShares)}{bar?' 股':''}</b></span><div className="kline-ma">{indicators.map(n=><span key={n} className={'kline-ma-'+n}>MA{n} <b>{displayPrice(averages.get(n),precision)}</b></span>)}</div></div>
    <div className="kline-inspect-actions"><Button className="kline-step" variant="ghost" disabled={!onPrevious} onClick={()=>onPrevious?.()}><ChevronLeft size={16}/>上一根</Button><Button className="kline-step" variant="ghost" disabled={!onNext} onClick={()=>onNext?.()}><ChevronRight size={16}/>下一根</Button>
      {onValid&&<Button className="kline-valid" variant="ghost" onClick={onValid}><ChevronLeft size={16}/>上一根有效柱</Button>}
      <Button className="kline-latest" variant="ghost" onClick={onLatest}><Crosshair size={16}/>回到最新</Button></div>
  </div>;
}
