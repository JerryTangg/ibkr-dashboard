import {useEffect, useMemo, useRef, useState} from 'react';
import {Tabs} from '@base-ui/react/tabs';
import {ArrowRight, Info, X} from 'lucide-react';
import {CartesianGrid, ComposedChart, LabelList, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps} from 'recharts';
import type {ReturnMethod} from '@backend/performance';
import type {ComparisonPoint, ComparisonSummary, PerformancePeriod} from '@backend/performance-comparison';
import {date, dec, money, signed} from '../shared/ui';
import {SegmentedControl} from '../shared/controls';
import {FilterSelect} from '../shared/filter-select';
import {apiFetch} from '../access/transport';
import './asset-chart.css';
import {useRouter} from '../../navigation';
import {chartReportHref, parseChartEntry, rememberChart, restoreChartPosition, type ChartReportEntry} from '../reports/chart-entry';

type Mode = 'nav' | 'return';
type Symbol = 'SPY' | 'QQQ';
type Point = ComparisonPoint & {time: number; accountValue: number | null; navValue: number | null; SPYValue: number | null; QQQValue: number | null; SPYLabel?: string; QQQLabel?: string};
const periods: {value: PerformancePeriod; label: string}[] = [
  {value: '1m', label: '近1月'}, {value: '3m', label: '近3月'}, {value: '6m', label: '近6月'}, {value: '1y', label: '近1年'}, {value: 'all', label: '全部'},
];
const seriesNames = {account: '我的账户', SPY: '标普500 · SPY', QQQ: '纳斯达克100 · QQQ'};
// Use the same colors for a series, its current value and its tooltip. The
// fallbacks preserve the web palette outside the iPhone dark analysis view.
const colors = {
  account: 'var(--analysis-account, #4c62e5)',
  SPY: 'var(--analysis-spy, #269a9e)',
  QQQ: 'var(--analysis-qqq, #d68d2d)',
};
const pct = (value: string | null | undefined) => value == null ? '—' : signed(value) + '%';
const formatNote = (value: string) => value.replace(/\d{8}/g, text => date(text));
function difference(value: string | null) {
  if (value === null) return '';
  if (dec(value).abs().lt('.005')) return '基本持平';
  return `${dec(value).gt(0) ? '领先' : '落后'} ${money(dec(value).abs())} 个百分点`;
}
function savedVisibility() {
  try {const saved = JSON.parse(localStorage.getItem('fomo.benchmark-visibility') || '{}'); return {SPY: saved.SPY !== false, QQQ: saved.QQQ !== false};}
  catch {return {SPY: true, QQQ: true};}
}
function ChartTooltip({active, payload = [], onInspect, method, mode, visible, onClose}:
  Partial<Pick<TooltipContentProps, 'active' | 'payload'>> & {onInspect: (value: string | null) => void; method: ReturnMethod; mode: Mode; visible: Record<Symbol, boolean>; onClose: () => void}) {
  const point = payload[0]?.payload as Point | undefined;
  useEffect(() => {onInspect(active && point ? point.date : null);}, [active, point?.date, onInspect]);
  useEffect(() => () => onInspect(null), [onInspect]);
  if (!active || !point) return null;
  return <div className="asset-chart-tooltip">
    <div className="asset-tooltip-heading"><time>{date(point.date)}{point.kind === 'opening' ? ' · 期初' : ''}</time>
      <button type="button" aria-label="关闭图表取值" onClick={onClose}><X size={14}/></button></div>
    <dl>{mode === 'nav' ? <div><dt>账户净资产 <small>USD</small></dt><dd>{point.nav === null ? '—' : '$' + money(point.nav)}</dd></div>
      : <>
        <div><dt style={{color: colors.account}}>我的账户</dt><dd>{pct(point.account)}</dd></div>
        {method === 'twr' && (['SPY', 'QQQ'] as const).filter(symbol => visible[symbol]).map(symbol => <div key={symbol}>
          <dt style={{color: colors[symbol]}}>{symbol}</dt><dd>{pct(point[symbol])}<small>{difference(point[`excess${symbol}`])}</small></dd>
        </div>)}
      </>}
    </dl>
    {point.issue && mode === 'return' && <p className="asset-tooltip-issue">{point.issue}</p>}
    <span>{mode === 'nav' ? '净资产包含入出金' : method === 'twr' ? '所选期间 · 含分红再投资 · 非年化' : '所选期间 · Modified Dietz · 日末资金流'}
      {mode === 'return' && method === 'twr' && (['SPY', 'QQQ'] as const).filter(symbol => visible[symbol] && point[`${symbol}Date`] && point[`${symbol}Date`] !== point.date)
        .map(symbol => <small key={symbol}>{symbol} 估值日 {date(point[`${symbol}Date`]!)}</small>)}</span>
  </div>;
}

function axisAmount(value: number) {
  return Math.abs(value) >= 10000 ? `${Number((value / 10000).toFixed(1))}万`
    : Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}千` : Number(value.toFixed(2)).toLocaleString('zh-CN');
}

export function AssetChart({data, returnMethod, onReturnMethodChange, search = ''}: {data: {snapshotId:string}; returnMethod: ReturnMethod; onReturnMethodChange: (method: ReturnMethod) => void; search?: string}) {
  const [origin] = useState(() => parseChartEntry(search));
  const [period, setPeriod] = useState<PerformancePeriod>(origin?.period || 'all');
  const [mode, setMode] = useState<Mode>(origin?.metric || 'return');
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => origin?.visible || savedVisibility());
  const [returnId] = useState(() => crypto.randomUUID());
  const entryLink = useRef<HTMLAnchorElement>(null), restored = useRef(false);
  const router = useRouter();
  const [dismissed, setDismissed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [response, setResponse] = useState<{key: string; value: ComparisonSummary | null; error: string | null} | null>(null);
  const requestKey = `${data.snapshotId}:${period}:${returnMethod}:${retry}`;
  const current = response?.key === requestKey ? response : null;
  const summary = current?.value;
  const reportRange = summary?.reportRanges?.[mode];
  const entry: ChartReportEntry | null = reportRange && !current?.error ? {...reportRange, snapshot: data.snapshotId, period, method: returnMethod, metric: mode, visible, returnId} : null;
  useEffect(() => {
    if (!origin || !summary || restored.current) return;
    const frame = requestAnimationFrame(() => {restored.current = true; restoreChartPosition(origin, entryLink.current);});
    return () => cancelAnimationFrame(frame);
  }, [origin, summary]);
  useEffect(() => {
    const controller = new AbortController();
    setHoveredDate(null); setDismissed(false);
    void (async () => {
      try {
        const query = new URLSearchParams({period, method: returnMethod, snapshot: data.snapshotId});
        const response = await apiFetch('/api/v1/performance?' + query, {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])});
        if (!response.ok) throw Error(response.status === 409 ? '账户数据已更新，请刷新页面' : '收益数据暂时无法加载');
        const value = await response.json() as ComparisonSummary | null;
        if (!value || value.snapshotId !== data.snapshotId || value.period !== period || value.method !== returnMethod) throw Error('收益数据版本不一致，请重试');
        if (!controller.signal.aborted) setResponse({key: requestKey, value, error: null});
      } catch (error) {
        if (!controller.signal.aborted) setResponse({key: requestKey, value: null,
          error: error instanceof Error && error.name !== 'TimeoutError' ? error.message : '收益数据加载超时，请重试'});
      }
    })();
    return () => controller.abort();
  }, [data.snapshotId, period, returnMethod, requestKey]);
  useEffect(() => {try {localStorage.setItem('fomo.benchmark-visibility', JSON.stringify(visible));} catch {/* Preference only. */}}, [visible]);

  const points = useMemo<Point[]>(() => {
    const source = mode === 'nav' ? summary?.navPoints.map(point => ({...point, kind: 'valuation' as const, account: null, issue: null,
      SPY: null, QQQ: null, excessSPY: null, excessQQQ: null, SPYDate: null, QQQDate: null})) : summary?.points;
    return (source || []).map((point, index, all) => ({...point,
      time: Date.UTC(Number(point.date.slice(0, 4)), Number(point.date.slice(4, 6)) - 1, Number(point.date.slice(6, 8))),
      accountValue: point.account === null ? null : Number(point.account), navValue: point.nav === null ? null : Number(point.nav),
      SPYValue: point.SPY === null ? null : Number(point.SPY), QQQValue: point.QQQ === null ? null : Number(point.QQQ),
      SPYLabel: index === all.length - 1 && point.SPY !== null ? 'SPY' : '', QQQLabel: index === all.length - 1 && point.QQQ !== null ? 'QQQ' : '',
    }));
  }, [summary, mode]);
  const last = points.at(-1), selected = points.find(point => point.date === hoveredDate) || last;
  const plotted = points.filter(point => mode === 'nav' ? point.navValue !== null : point.accountValue !== null || (returnMethod === 'twr' && ((visible.SPY && point.SPYValue !== null) || (visible.QQQ && point.QQQValue !== null)))).length;
  const ticks = [...new Set(Array.from({length: Math.min(5, points.length)}, (_, i) => points[Math.round(i * (points.length - 1) / Math.max(1, Math.min(5, points.length) - 1))].time))];
  const notices = mode === 'return' ? [...(summary?.notes || []), ...(['SPY', 'QQQ'] as const).flatMap(symbol => {
    const item = summary?.benchmarks[symbol]; return returnMethod === 'twr' && item?.issue ? [`${symbol}：${item.issue}`] : [];
  })] : [];
  const pending = !current;
  const error = current?.error || (mode === 'nav' && reportRange ? null : summary?.issue);
  const labelSeparation = last?.SPYValue != null && last?.QQQValue != null && Math.abs(last.SPYValue - last.QQQValue) < 2;
  const chart = <>
    <div className="asset-chart-summary" aria-label="所选期间收益读数" aria-busy={pending}>
      {mode === 'nav' ? <div className="asset-chart-nav-readout"><span>账户净资产</span><strong>{selected?.nav == null ? '—' : '$' + money(selected.nav)}</strong><small>USD</small></div>
        : <>
          <div className="benchmark-readouts">
            <div className="benchmark-readout" style={{color: colors.account}}><span><i aria-hidden="true"/>我的账户 · {periods.find(item => item.value === period)?.label}</span><strong>{pending ? '—' : pct(selected?.account)}</strong></div>
            {returnMethod === 'twr' && (['SPY', 'QQQ'] as const).map(symbol => <button type="button" key={symbol} className="benchmark-readout benchmark-toggle"
              style={{color: colors[symbol]}} aria-pressed={visible[symbol]} aria-label={`${visible[symbol] ? '隐藏' : '显示'} ${seriesNames[symbol]} 曲线`}
              onClick={() => setVisible(state => ({...state, [symbol]: !state[symbol]}))}>
              <span><i aria-hidden="true"/>{seriesNames[symbol]}</span><strong>{pending ? '—' : pct(selected?.[symbol])}</strong>
            </button>)}
          </div>
          <div className="asset-chart-method"><FilterSelect label="收益率算法" ariaLabel="收益率计算方式" value={returnMethod}
            onValueChange={value => {if (value === 'twr' || value === 'mwr') onReturnMethodChange(value);}}
            options={[{value: 'twr', label: '时间加权 TWR'}, {value: 'mwr', label: '资金加权 MWR'}]}/></div>
        </>}
    </div>
    {mode === 'return' && returnMethod === 'mwr' && <p className="asset-chart-notice">此处为所选期间的资金加权收益率。<button type="button" onClick={() => onReturnMethodChange('twr')}>切换时间加权可对比指数</button></p>}
    {!error && last && plotted ? <div className="asset-chart-canvas" onMouseLeave={() => setHoveredDate(null)} onTouchStart={() => setDismissed(false)}
      onKeyDown={event => {if (event.key === 'Escape') {setDismissed(true); setHoveredDate(null);} else setDismissed(false);}}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width: 1, height: 200}}>
        <ComposedChart data={points} margin={{top: 16, right: 0, bottom: 0, left: 2}} accessibilityLayer onMouseMove={() => setDismissed(false)}>
          <CartesianGrid stroke="#e9edf4" vertical={false}/>
          <XAxis dataKey="time" type="number" scale="time" ticks={ticks} domain={points.length === 1 ? [last.time - 43200000, last.time + 43200000] : ['dataMin', 'dataMax']}
            tickFormatter={value => {const d = new Date(Number(value)); return `${d.getUTCMonth() + 1}/${String(d.getUTCDate()).padStart(2, '0')}`;}}
            tickLine={false} axisLine={false} tick={{fill: '#71809a', fontSize: 11}} minTickGap={20} interval="preserveStartEnd" tickMargin={12} height={32} padding={{left: 0, right: mode === 'return' && returnMethod === 'twr' ? 46 : 4}}/>
          <YAxis orientation="right" tickLine={false} axisLine={false} tickMargin={10} tick={{fill: '#71809a', fontSize: 11}} width={50} tickCount={4}
            tickFormatter={value => mode === 'nav' ? axisAmount(Number(value)) : `${Number(Number(value).toFixed(1))}%`}
            domain={([min, max]: readonly [number, number]) => {const padding = Math.max((max - min) * .12, Math.abs(max) * .01, .1);
              return mode === 'nav' ? [min - padding, max + padding] : [Math.min(0, min) - (min < 0 ? padding : 0), Math.max(0, max) + padding];}}/>
          {mode === 'return' && <ReferenceLine y={0} stroke="#c8d1e1"/>}
          <Tooltip active={dismissed ? false : undefined} content={<ChartTooltip onInspect={setHoveredDate} method={returnMethod} mode={mode} visible={visible}
            onClose={() => {setDismissed(true); setHoveredDate(null);}}/>} cursor={{stroke: '#aab5cb', strokeWidth: 1}}
            filterNull={false} isAnimationActive={false} offset={10} wrapperStyle={{outline: 'none', zIndex: 3}}/>
          {mode === 'return' && returnMethod === 'twr' && (['SPY', 'QQQ'] as const).filter(symbol => visible[symbol] && summary?.benchmarks[symbol].available).map(symbol =>
            <Line key={symbol} dataKey={`${symbol}Value`} name={seriesNames[symbol]} type="linear" stroke={colors[symbol]} strokeWidth={1.7}
              dot={plotted === 1 ? {r: 3} : false} activeDot={{r: 3, stroke: '#fff', strokeWidth: 2}} isAnimationActive={false} connectNulls={false}>
              <LabelList dataKey={`${symbol}Label`} position="right" offset={9} fill={colors[symbol]} fontSize={11}
                dy={labelSeparation ? (symbol === 'SPY' ? -9 : 9) : 0}/>
            </Line>)}
          <Line type="linear" dataKey={mode === 'nav' ? 'navValue' : 'accountValue'} name={mode === 'nav' ? '账户净资产' : '我的账户'}
            stroke={colors.account} strokeWidth={2.4} dot={plotted === 1 ? {r: 4, fill: colors.account, stroke: '#fff', strokeWidth: 2} : false}
            activeDot={{r: 4, stroke: '#fff', strokeWidth: 2}} isAnimationActive={false} connectNulls={false}/>
        </ComposedChart>
      </ResponsiveContainer>
    </div> : <div className="asset-chart-empty" role="status">{pending ? '正在加载收益走势…' : error || selected?.issue || '该期间没有可计算的收益数据'}
      {!pending && <button type="button" onClick={() => setRetry(value => value + 1)}>重试</button>}</div>}
    {notices.length > 0 && <div className="asset-chart-notices" role="status">{notices.map(note => <span key={note}>{formatNote(note)}</span>)}
      {returnMethod === 'twr' && (summary?.benchmarks.SPY.issue || summary?.benchmarks.QQQ.issue) && <button type="button" onClick={() => setRetry(value => value + 1)}>重试</button>}</div>}
    <details className="asset-chart-explanation">
      <summary>口径说明<Info size={13}/></summary>
      <div>
        <p>顶部为整个已记录期间的累计结果；图表按所选期间重新计算，收益率不年化。净资产包含入出金。</p>
        {summary && <p>图表期初 {date(summary.openingDate)}，首个收益日 {date(summary.start)}，截止 {date(mode === 'nav' ? summary.requestedEnd : summary.end)}。期初 0% 为绘图锚点，首日真实收益保留。</p>}
        <p>TWR 按已核验日收益连续计算。MWR 使用 Modified Dietz，入出金按日末和实际日历天数加权；此模式仅展示账户。</p>
        <p>SPY 和 QQQ 分别作为标普500、纳斯达克100的 ETF 代理。USD 市场收盘总回报，由富途未复权日线、现金分红和拆并股计算，分红在除息日收盘再投资；未额外模拟个人税费及交易成本。</p>
        <p>已确认休市日沿用前一有效估值；交易日缺数不补零。指数与账户的可用对比使用共同截止日，图例显隐不改变期间。</p>
        {summary && returnMethod === 'twr' && (['SPY', 'QQQ'] as const).map(symbol => {
          const meta = summary.benchmarks[symbol]; return <p key={symbol}>{symbol}：{meta.available ? `期初估值 ${date(meta.openingValuation!)}，期末估值 ${date(meta.closingValuation!)}；来源版本 ${meta.version?.slice(0, 8)}` : meta.issue || '当前未用于比较'}。</p>;
        })}
      </div>
    </details>
    {summary && <p className="sr-only">所选期间 {date(summary.start)} 至 {date(mode === 'nav' ? summary.requestedEnd : summary.end)}。
      {mode === 'nav' ? `账户净资产 ${last?.nav == null ? '暂不可用' : money(last.nav) + ' USD'}。` : <>我的账户 {pct(last?.account)}。
        {returnMethod === 'twr' && (['SPY', 'QQQ'] as const).filter(symbol => visible[symbol]).map(symbol => last?.[symbol] == null
          ? `${symbol} 暂不可用。` : `${symbol} ${pct(last[symbol])}，${difference(last[`excess${symbol}`])}。`)}</>}
    </p>}
  </>;
  return <section id="account-history" className="portfolio-chart account-history" aria-label="账户走势">
    <Tabs.Root value={mode} onValueChange={value => {if (value === 'nav' || value === 'return') {setMode(value); setHoveredDate(null); setDismissed(false);}}}>
      <div className="asset-chart-toolbar"><Tabs.List className="asset-chart-tabs" aria-label="走势指标" activateOnFocus>
        <Tabs.Tab value="return" className="asset-chart-tab">收益率</Tabs.Tab><Tabs.Tab value="nav" className="asset-chart-tab">资产净值</Tabs.Tab>
      </Tabs.List><div className="asset-chart-ranges"><SegmentedControl label="图表时间范围" value={period} onValueChange={setPeriod} options={periods}/></div>
        {entry ? <a ref={entryLink} className="asset-period-report" href={chartReportHref(entry)} onClick={event => {
          rememberChart(entry);
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {event.preventDefault(); router.push(chartReportHref(entry));}
        }}>查看本期报表<ArrowRight size={14}/></a> : <span className="asset-period-report" aria-disabled="true">查看本期报表<ArrowRight size={14}/></span>}
      </div>
      {origin && summary && origin.snapshot !== data.snapshotId && reportRange && (origin.from !== reportRange.from || origin.to !== reportRange.to) && <p className="asset-chart-notice" role="status">账户数据已更新，当前实际期间为 {date(reportRange.from)} — {date(reportRange.to)}。</p>}
      <Tabs.Panel value="return" className="asset-chart-panel" aria-label="收益率走势">{chart}</Tabs.Panel>
      <Tabs.Panel value="nav" className="asset-chart-panel" aria-label="资产净值走势">{chart}</Tabs.Panel>
    </Tabs.Root>
  </section>;
}
