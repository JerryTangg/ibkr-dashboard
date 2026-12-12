import {useEffect, useRef, useState} from 'react';
import {Popover} from '@base-ui/react/popover';
import {Info} from 'lucide-react';
import type {StrikeDistance, UnderlyingQuote} from '@backend/option-strike-distance/types';
import {beijingTime} from '../shared/time';
import './strike-distance.css';

const states: Record<UnderlyingQuote['status'], string> = {realtime: '实时', closed: '休市', frozen: '冻结', delayed: '延迟', snapshot: '快照', eod: '日终'};
const quoteState = (q: UnderlyingQuote) => (q.mode === 'delayed_frozen' ? '延迟冻结' : states[q.status]) + (q.market === 'closed' && q.status !== 'closed' ? ' · 休市' : '');
export function distanceLabel(item?: StrikeDistance, error = '', loading = false) {
  if (error) return '暂无标的报价';
  if (!item) return loading ? '正在核对标的报价…' : '暂无标的报价';
  if (item.status === 'contract_unverified') return '合约资料待核对';
  if (item.status !== 'ready' || !item.display || !item.quote) return '暂无标的报价';
  const moneyness = item.moneyness === 'atm' ? '平值' : `${item.moneyness === 'itm' ? '价内' : '价外'} ${item.display.amount} ${item.currency}`;
  return (item.quote.status === 'realtime' ? '' : quoteState(item.quote) + ' · ') + moneyness;
}
function QuoteEvidence({item}: {item: StrikeDistance}) {
  const q = item.quote!, display = item.display!;
  const method = q.method === 'midpoint' ? '买卖中间价' : q.method === 'report_mark' ? '正股日终估价' : '最近成交价';
  const timeKind = q.timeBasis === 'received' ? '采集接收时间' : q.timeBasis === 'exchange' ? '交易所报价时间' : '报表日';
  return <>
    <dl className="strike-distance-prices"><div><dt>正股报价</dt><dd>{display.underlyingPrice} {q.currency}</dd></div>
      <div><dt>行权价</dt><dd>{display.strike} {item.currency}</dd></div></dl>
    <p className="strike-distance-condition">{item.direction === 'at' ? '正股已达行权价' : `正股再${item.direction === 'down' ? '跌' : '涨'} ${display.percent}% 触及行权价`}</p>
    <div className="strike-distance-source"><span>{q.provider} · {quoteState(q)}</span><span>{q.reportDate ? q.reportDate.replaceAll('-', '.') + ' 报表日' : beijingTime(q.at).slice(0, -3) + ' 北京时间'}</span></div>
    <p className="strike-distance-method">{method} · {timeKind}{q.source === 'watchlist' ? ' · 已有自选' : q.source === 'holding' ? ' · 正股持仓行情' : ''}</p>
    {q.note && <p className="strike-distance-reason">{q.note}</p>}
    {item.reason && <p className="strike-distance-reason">{item.reason}</p>}
  </>;
}
export function StrikeDistanceMarker({item, error, loading, contractLabel, reload}: {
  item?: StrikeDistance; error: string; loading: boolean; contractLabel: string; reload: () => void;
}) {
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width:760px)').matches), [open, setOpen] = useState(false);
  const inline = useRef<HTMLSpanElement>(null);
  useEffect(() => {const media = window.matchMedia('(max-width:760px)'); const change = () => {setMobile(media.matches); setOpen(false);};
    media.addEventListener('change', change); return () => media.removeEventListener('change', change);}, []);
  const label = distanceLabel(item, error, loading), ready = !error && item?.status === 'ready' && !!item.display && !!item.quote;
  const popup = <Popover.Positioner side="bottom" align="start" sideOffset={8} collisionPadding={16}
    className={`strike-distance-positioner ${mobile ? 'strike-distance-inline' : ''}`}>
    <Popover.Popup className="strike-distance-popover" initialFocus={how => how === 'keyboard'}>
      <Popover.Title>距行权价</Popover.Title>
      {ready ? <QuoteEvidence item={item!}/> : <p className="strike-distance-reason" role="status">{error || item?.reason || '正在核对当前合约的标的身份与报价。'}</p>}
      <button type="button" className="strike-distance-reload" onClick={reload} disabled={loading}>{loading ? '核对中…' : '重新核对'}</button>
    </Popover.Popup>
  </Popover.Positioner>;
  return <span className={`strike-distance-marker ${ready ? '' : 'strike-distance-unavailable'}`} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="strike-distance-trigger" aria-label={`${contractLabel}，距行权价：${label}`}>
        <span>{label}</span><Info size={14} aria-hidden="true"/>
      </Popover.Trigger>
      {mobile && <span ref={inline} className="strike-distance-slot"/>}
      <Popover.Portal container={mobile ? inline : undefined}>{popup}</Popover.Portal>
    </Popover.Root>
  </span>;
}
