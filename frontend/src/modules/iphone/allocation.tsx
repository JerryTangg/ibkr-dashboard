import {useEffect, useId, useRef, useState} from 'react';
import {ChevronDown, ChevronRight, ChevronUp, Circle} from 'lucide-react';
import {Pie, PieChart} from 'recharts';
import type {Row} from '@backend/accounting';
import type {OverviewData} from '@backend/ledger-view-types';
import type {PageReader} from '../data/page-reader';
import {displaySymbol} from '../positions/presentation';
import {readStockWeights, stockMoney, type StockWeights} from './weights';
import './allocation.css';

type Props = {data: OverviewData; reader: PageReader; onDetail: (row: Row) => void; onChanged: () => Promise<void>};

export function StockAllocation(props: Props) {
  // Discard the previous snapshot's amounts and expansion state synchronously.
  return <Allocation key={props.data.snapshotId} {...props}/>;
}

function Allocation({data, reader, onDetail, onChanged}: Props) {
  const title = useId();
  const extraId = useId();
  const section = useRef<HTMLElement>(null);
  const otherButton = useRef<HTMLButtonElement>(null);
  const [weights, setWeights] = useState<StockWeights>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [byValue, setByValue] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    async function load() {
      try {
        const next = await readStockWeights(reader, data, signal);
        if (!signal.aborted) setWeights(next);
      } catch (cause) {
        if (signal.aborted) return;
        setError(cause instanceof Error && cause.message === 'SNAPSHOT_CHANGED'
          ? '账户数据已更新，请刷新总览' : '股票配置暂时无法读取');
      }
    }
    // Leave the first viewport's bandwidth for the overview and its NAV history.
    let observer: IntersectionObserver | undefined;
    if (section.current && typeof IntersectionObserver !== 'undefined' && !attempt) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer?.disconnect();
          void load();
        }
      }, {rootMargin: '64px 0px'});
      observer.observe(section.current);
    } else void load();
    return () => {observer?.disconnect(); controller.abort();};
  }, [data, reader, attempt]);

  async function retry() {
    setError('');
    try {
      await onChanged();
      setAttempt(n => n + 1);
    } catch {
      setError('暂时无法更新总览');
    }
  }

  function revealOther() {
    setExpanded(true);
    otherButton.current?.focus({preventScroll: true});
    otherButton.current?.scrollIntoView({block: 'center'});
  }

  const showValue = byValue || !!weights?.note;
  function rowButton(row: StockWeights['extra'][number], fill?: string) {
    const {position, value, short, percent} = row;
    const symbol = displaySymbol(position);
    return <button key={position.conid} type="button" className="phone-weight-row" onClick={() => onDetail(position)}>
      {fill && <Circle aria-hidden="true" size={14} stroke="none" fill={fill}/>}
      <b>{symbol}</b>
      <span>{short && '空头 · '}{position.description}</span>
      <strong>{showValue ? stockMoney(value) : percent}</strong>
      <ChevronRight aria-hidden="true" size={17}/>
    </button>;
  }

  return <section className="phone-weights" ref={section} aria-labelledby={title}>
    <div className="phone-weights-head">
      <h2 id={title}>股票配置</h2>
      {weights && !weights.note && <div role="group" aria-label="股票配置显示方式">
        <button type="button" aria-pressed={!byValue} onClick={() => setByValue(false)}>占比</button>
        <button type="button" aria-pressed={byValue} onClick={() => setByValue(true)}>市值</button>
      </div>}
    </div>
    {!weights ? <p role="status">{error || '正在读取股票配置…'}
      {error && <button type="button" onClick={retry}>重试</button>}</p>
      : <>
        {weights.note ? <p role="status">{weights.note}</p> :
          <StockRing weights={weights} onDetail={onDetail} onOther={revealOther}/>}
        <div role="group" aria-label={showValue ? '股票市值，美元' : '占股票市值比例'}>
          {weights.primary.map(row => rowButton(row, row.ratio ? row.fill : undefined))}
          {weights.extra.length > 0 && <>
            <button ref={otherButton} type="button" className="phone-weight-row" aria-expanded={expanded} aria-controls={extraId}
              onClick={() => setExpanded(value => !value)}>
              {weights.other && weights.other.ratio > 0 && <Circle aria-hidden="true" size={14} stroke="none" fill={weights.other.fill}/>}
              <b>其他</b><span>{weights.extra.length} 只</span>
              <strong>{weights.other && (showValue ? stockMoney(weights.other.value) : weights.other.percent)}</strong>
              {expanded ? <ChevronUp aria-hidden="true" size={17}/> : <ChevronDown aria-hidden="true" size={17}/>}
            </button>
            <div id={extraId} hidden={!expanded}>
              {expanded && weights.extra.map(row => rowButton(row))}
            </div>
          </>}
        </div>
      </>}
  </section>;
}

function StockRing({weights, onDetail, onOther}: {weights: StockWeights; onDetail: Props['onDetail']; onOther: () => void}) {
  const total = stockMoney(weights.total);
  // A stroke would completely cover a tiny position. Never inflate its angle.
  const separate = weights.slices.length > 1 && weights.slices.every(slice => slice.ratio > .005);
  return <div className="phone-weight-ring" data-long={total.length > 16 || undefined}>
    <div className="phone-weight-chart" aria-hidden="true">
      <PieChart responsive width="100%" height="100%" accessibilityLayer={false} margin={{top: 0, bottom: 0, right: 0, left: 0}}>
          <Pie data={weights.slices} dataKey="ratio" startAngle={90} endAngle={-270}
            innerRadius="64%" outerRadius="100%" stroke="var(--ph-bg)" strokeWidth={separate ? 1.5 : 0}
            rootTabIndex={-1} isAnimationActive={false} onClick={(_, index) => {
              const position = weights.slices[index].position;
              if (position) onDetail(position);
              else onOther();
            }}/>
      </PieChart>
    </div>
    <div className="phone-weight-total">
      <span>股票市值</span>
      <strong style={{fontSize: total.length > 16 ? '19px' : `min(26px, ${99 / total.length}cqi)`}}>{total}</strong>
      <span>USD</span>
    </div>
  </div>;
}
