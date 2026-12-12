import {ArrowLeftRight, ChevronLeft, ChevronRight, Crosshair} from 'lucide-react';
import type {Interval} from '@backend/stock-kline/types';
import {Button} from '../shared/controls';
import {displayPrice, intervalNames, slotLabel} from './model';
import type {Measurement, MeasurementPoint, MeasurementReadout} from './measurement';

function Endpoint({letter, label, point, interval, zone, currency, precision, candidate}: {
  letter: 'A' | 'B'; label: string; point: MeasurementPoint; interval: Interval; zone: string;
  currency: string; precision: number; candidate: boolean;
}) {
  const {slot, state} = point;
  return <div className="kline-endpoint" data-endpoint={letter} data-key={slot?.key}>
    <span className={'kline-endpoint-letter' + (candidate || !point.confirmed ? ' is-candidate' : '')}>{letter}</span>
    <div className="kline-endpoint-time">
      <strong>{label}{slot && <> <span className={interval.endsWith('m')&&slot.end?'kline-endpoint-minute':undefined}>{slotLabel(slot, interval, zone)}</span></>}</strong>
      <small>{slot && <time dateTime={slot.tradingDate}>{slot.tradingDate}</time>}<span>{state}</span></small>
    </div>
    {slot?.bar && <span className="kline-endpoint-close"><small>收</small> <b>{displayPrice(slot.bar.close, precision)}</b> <small>{currency}</small></span>}
    {!slot?.bar && <span className="kline-endpoint-close" aria-label="收盘价暂无">—</span>}
  </div>;
}

export function MeasurementCard({phase, readout, interval, zone, zoneName, currency, precision, previous, next, onConfirm, onRestart, onExit, onLatest}: {
  phase: Measurement['phase']; readout: MeasurementReadout; interval: Interval; zone: string; zoneName: string;
  currency: string; precision: number; previous: (() => void) | null; next: (() => void) | null;
  onConfirm: () => void; onRestart: () => void; onExit: () => void; onLatest: () => void;
}) {
  const {start, end, issue, result, hasGap} = readout;
  const complete = phase === 'complete';
  const endpointProps = {interval, zone, currency, precision};
  return <section className="kline-measurement" aria-labelledby="kline-measurement-title" data-phase={phase}>
    <header className="kline-measurement-heading">
      <div>
        <h2 id="kline-measurement-title"><ArrowLeftRight size={18} aria-hidden="true"/>{complete ? '两点测量' : phase === 'start' ? '选择起点 A' : '选择终点 B'}</h2>
        <small>{intervalNames[interval]} · {zoneName} · 前复权</small>
      </div>
      <Button variant="ghost" className="kline-measurement-exit" onClick={onExit}>{complete ? '结束测量' : '取消'}</Button>
    </header>
    <div className="kline-measurement-values">
      <Endpoint {...endpointProps} letter="A" label={phase === 'start' ? '候选起点' : '已设起点'} point={start} candidate={phase === 'start'}/>
      {end && <Endpoint {...endpointProps} letter="B" label={complete ? '终点' : '候选终点'} point={end} candidate={!complete}/>}
      {result && <div className="kline-measurement-result">
        <span>收盘价变化</span>
        <div className={result.direction === 'flat' ? undefined : `kline-${result.direction}`}>
          {result.direction === 'flat' && <span>持平</span>}<strong>{result.change}</strong><span>{currency}</span><b>{result.percent ?? '—'}</b>
        </div>
        {result.percent === null && <small>起点收盘价为零，涨跌幅无法计算。</small>}
      </div>}
    </div>
    {issue && <p className="kline-measurement-message" id="kline-measurement-issue">{issue}</p>}
    {hasGap && <p className="kline-measurement-message">两端之间有待核实数据缺口。</p>}
    <div className="kline-measurement-actions">
      {!complete && <>
        <Button variant="ghost" className="kline-measurement-step" disabled={!previous} onClick={previous ?? undefined}><ChevronLeft size={16} aria-hidden="true"/>上一根</Button>
        <Button variant="ghost" className="kline-measurement-step" disabled={!next} onClick={next ?? undefined}>下一根<ChevronRight size={16} aria-hidden="true"/></Button>
        <Button variant="primary" className="kline-measurement-confirm" disabled={!!issue} aria-describedby={issue ? 'kline-measurement-issue' : undefined} onClick={onConfirm}>
          {phase === 'start' ? '确认起点' : '确认终点'}
        </Button>
      </>}
      {phase !== 'start' && <Button variant="bare" onClick={onRestart}>{complete ? '重新测量' : '重设起点'}</Button>}
      <Button variant="bare" className="kline-measurement-latest" onClick={onLatest}><Crosshair size={16} aria-hidden="true"/>回到最新</Button>
    </div>
  </section>;
}
