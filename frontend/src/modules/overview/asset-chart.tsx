import {useEffect, useMemo, useState} from 'react';
import {Tabs} from '@base-ui/react/tabs';
import {Area, AreaChart, CartesianGrid, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps} from 'recharts';
import {type Data, date, dec, money, signed} from '../shared/ui';
import {reportMonthsAgo} from '../shared/time';
import {SegmentedControl} from '../shared/controls';
import './asset-chart.css';

type Mode = 'nav' | 'return';
type Period = '1m' | '3m' | '6m' | '1y' | 'all';
const periods: {value: Period; label: string; months: number}[] = [
  {value: '1m', label: '近1月', months: 1},
  {value: '3m', label: '近3月', months: 3},
  {value: '6m', label: '近6月', months: 6},
  {value: '1y', label: '近1年', months: 12},
  {value: 'all', label: '全部', months: 0},
];
type Point = {date: string; time: number; nav: string; cumulativeTwr: string; value: number};

function ChartTooltip({active = false, payload = [], onInspect}: Partial<Pick<TooltipContentProps, 'active' | 'payload'>> & {onInspect: (date: string | null) => void}) {
  const point = payload[0]?.payload as Point | undefined;
  useEffect(() => {onInspect(active && point ? point.date : null);}, [active, point, onInspect]);
  useEffect(() => () => onInspect(null), [onInspect]);
  if (!active || !point) return null;
  return <div className="asset-chart-tooltip">
    <time>{date(point.date)}</time>
    <dl>
      <div><dt>账户净资产 <small>USD</small></dt><dd>${money(point.nav)}</dd></div>
      <div><dt>累计收益率</dt><dd>{signed(point.cumulativeTwr)}%</dd></div>
    </dl>
    <span>日终数据 · 收益率自成立以来</span>
  </div>;
}

function axisAmount(value: number) {
  return Math.abs(value) >= 10000 ? `${Number((value / 10000).toFixed(1))}万`
    : Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}千` : Number(value.toFixed(2)).toLocaleString('zh-CN');
}

export function AssetChart({data}: {data: Data}) {
  const [period, setPeriod] = useState<Period>('all');
  const [mode, setMode] = useState<Mode>('nav');
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const points = useMemo(() => {
    const first = data.days.find(day => dec(day.nav).gt(1))?.date || data.period[0];
    const lastDate = data.days.at(-1)?.date || data.period[1];
    const since = reportMonthsAgo(lastDate, periods.find(range => range.value === period)!.months);
    return data.days.filter(day => day.date >= first && (period === 'all' || day.date >= since))
      .map(day => ({date: day.date, time: Date.UTC(Number(day.date.slice(0, 4)), Number(day.date.slice(4, 6)) - 1, Number(day.date.slice(6, 8))),
        nav: day.nav, cumulativeTwr: day.cumulativeTwr, value: Number(mode === 'nav' ? day.nav : day.cumulativeTwr)}));
  }, [data, period, mode]);
  const last = points.at(-1);
  const selected = points.find(point => point.date === hoveredDate) || last;
  const ticks = [...new Set(Array.from({length: Math.min(5, points.length)}, (_, index) =>
    points[Math.round(index * (points.length - 1) / Math.max(1, Math.min(5, points.length) - 1))].time))];
  const chart = <>
    {selected && <div className="asset-chart-readout" aria-label="图表数值">
      <strong className={mode === 'return' ? (dec(selected.cumulativeTwr).gte(0) ? 'positive' : 'negative') : ''}>
        {mode === 'nav' ? `$${money(selected.nav)}` : `${signed(selected.cumulativeTwr)}%`}
      </strong>
      <span className="asset-chart-measure">{mode === 'nav' ? 'USD' : '时间加权 TWR'}</span>
      <time dateTime={`${selected.date.slice(0, 4)}-${selected.date.slice(4, 6)}-${selected.date.slice(6, 8)}`}>{date(selected.date)}</time>
      <span className="asset-chart-day-end">日终</span>
    </div>}
    {last ? <div className="asset-chart-canvas">
      <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width: 1, height: 180}}>
        <AreaChart data={points} margin={{top: 10, right: 0, bottom: 0, left: 0}} accessibilityLayer>
          <CartesianGrid stroke="#e9edf4" strokeDasharray="3 5" vertical={false}/>
          <XAxis dataKey="time" type="number" scale="time" ticks={ticks}
            domain={points.length === 1 ? [last.time - 43200000, last.time + 43200000] : ['dataMin', 'dataMax']}
            tickFormatter={value => {const d = new Date(Number(value)); return `${d.getUTCMonth() + 1}/${String(d.getUTCDate()).padStart(2, '0')}`;}}
            tickLine={false} axisLine={false} tick={{fill: '#8190a5', fontSize: 11}}
            minTickGap={20} interval="preserveStartEnd" tickMargin={12} height={32} padding={{left: 18, right: 6}}/>
          <YAxis orientation="right" tickLine={false} axisLine={false} tickMargin={10}
            tick={{fill: '#8190a5', fontSize: 11}} width={54} tickCount={4}
            tickFormatter={value => mode === 'nav' ? axisAmount(Number(value)) : `${Number(Number(value).toFixed(1))}%`}
            domain={([min, max]: readonly [number, number]) => {
              const padding = Math.max((max - min) * .1, Math.abs(max) * .01, .01);
              return [mode === 'nav' ? Math.max(0, min - padding) : min - padding, max + padding];
            }}/>
          {mode === 'return' && <ReferenceLine y={0} stroke="#bdc7d7" strokeDasharray="4 4"/>}
          <Tooltip content={<ChartTooltip onInspect={setHoveredDate}/>} cursor={{stroke: '#aab5cb', strokeWidth: 1, strokeDasharray: '3 3'}}
            isAnimationActive={false} offset={12} wrapperStyle={{outline: 'none'}}/>
          <Area type="linear" dataKey="value" name={mode === 'nav' ? '账户净资产' : '累计收益率'}
            stroke="#4c62e5" strokeWidth={2.2} fill="#eef1ff" fillOpacity={.65}
            dot={points.length === 1 ? {r: 4, fill: '#4c62e5', stroke: '#fff', strokeWidth: 2} : false}
            activeDot={{r: 4, stroke: '#fff', strokeWidth: 2}} isAnimationActive={false}/>
          {points.length > 1 && <ReferenceDot x={last.time} y={last.value} r={3.5} fill="#4c62e5" stroke="#fff" strokeWidth={2}/>}
        </AreaChart>
      </ResponsiveContainer>
    </div> : <div className="asset-chart-empty" role="status">该时间范围内暂无数据</div>}
    <div className="asset-chart-caption">
      <span>{mode === 'nav' ? '净资产包含入出金' : '累计收益率自成立以来计算'}</span>
      {last && <span>{date(points[0].date)} — {date(last.date)}</span>}
    </div>
    {last && <p className="sr-only">图表范围 {date(points[0].date)} 至 {date(last.date)}。最近{mode === 'nav' ? '账户净资产' : '累计收益率'} {mode === 'nav' ? money(last.nav) + ' USD' : signed(last.cumulativeTwr) + '%'}。时间范围仅筛选日期，累计收益率不重新归零。</p>}
  </>;

  return <section className="portfolio-chart account-history" aria-label="账户走势">
    <Tabs.Root value={mode} onValueChange={value => {if (value === 'nav' || value === 'return') {setMode(value); setHoveredDate(null);}}}>
      <div className="asset-chart-toolbar">
        <Tabs.List className="asset-chart-tabs" aria-label="走势指标" activateOnFocus>
          <Tabs.Tab value="nav" className="asset-chart-tab">资产净值</Tabs.Tab>
          <Tabs.Tab value="return" className="asset-chart-tab">累计收益率</Tabs.Tab>
        </Tabs.List>
        <div className="asset-chart-ranges">
          <SegmentedControl label="图表时间范围" value={period} onValueChange={value => {setPeriod(value); setHoveredDate(null);}} options={periods}/>
        </div>
      </div>
      <Tabs.Panel value="nav" className="asset-chart-panel" aria-label="资产净值走势">{chart}</Tabs.Panel>
      <Tabs.Panel value="return" className="asset-chart-panel" aria-label="累计收益率走势">{chart}</Tabs.Panel>
    </Tabs.Root>
  </section>;
}
