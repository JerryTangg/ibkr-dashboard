import {useMemo, useState} from 'react';
import {Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {ChevronRight, Info} from 'lucide-react';
import type {ReportMetadata} from '@backend/reports';
import {SegmentedControl, Button} from '../shared/controls';
import {FilterSelect} from '../shared/filter-select';
import {money, signed, color, date} from '../shared/ui';

export function ReportOverview({report, onIncome, initialMethod = 'twr', initialMetric = 'return'}: {report: ReportMetadata; onIncome: (group: string) => void; initialMethod?: 'twr' | 'mwr'; initialMetric?: 'return' | 'nav'}) {
  const [method, setMethod] = useState<'twr' | 'mwr'>(initialMethod), [mode, setMode] = useState<'return' | 'nav'>(initialMetric), [index, setIndex] = useState<number | null>(null);
  const o = report.overview, currency = o.currency;
  const points = useMemo(() => o.points.map(p => ({...p, timestamp: Date.parse(`${p.date.slice(0, 4)}-${p.date.slice(4, 6)}-${p.date.slice(6)}T00:00:00Z`), value: p[mode === 'nav' ? 'nav' : method] === null ? null : Number(p[mode === 'nav' ? 'nav' : method])})), [o.points, mode, method]);
  const current = index === null ? undefined : points[index];
  const metrics = [{label: '期间收益', value: o.profit, positive: true}, {label: '期间收益率', value: o[method], percent: true, positive: true}, {label: '期末净资产', value: o.ending}, {label: '净入金', value: o.netFlow}];
  return <div className="report-overview">
    <div className="report-metrics">{metrics.map(m => <section key={m.label}>
      <div className="report-metric-label">{m.label}{m.percent && <FilterSelect label="收益率算法" ariaLabel="期间收益率算法" value={method} onValueChange={v => setMethod(v as 'twr' | 'mwr')} options={[{value: 'twr', label: 'TWR'}, {value: 'mwr', label: 'MWR'}]}/>}</div>
      <strong className={m.positive && m.value !== null ? color(m.value) : ''}>{m.value === null ? '—' : m.positive ? signed(m.value) : money(m.value)}<small>{m.percent ? '%' : currency}</small></strong>
    </section>)}</div>
    {o.issue && <div className="report-notice" role="status"><Info size={16}/><span>{o.issue}。可继续查看报表明细。</span></div>}
    {!o.issue && method === 'mwr' && o.mwr === null && <p className="report-notice" role="status">加权投入资金不足，暂无法计算 MWR。</p>}
    <section className="report-chart" aria-label="报表期间走势">
      <div className="report-chart-header"><SegmentedControl label="报表图表指标" value={mode} onValueChange={v => {setMode(v); setIndex(null);}} options={[{value: 'return', label: '期间收益率'}, {value: 'nav', label: '资产净值'}]}/><span>{mode === 'nav' ? currency : method.toUpperCase() + ' · 非年化'}</span></div>
      {points.length ? <>
        <div className="report-chart-readout" aria-live="polite">{current ? `${date(current.date)}  ${current.value == null ? '暂不可用' : mode === 'nav' ? money(current.value) + ' ' + currency : signed(current.value) + '%'}` : '\u00a0'}</div>
        <div className="report-chart-canvas" tabIndex={0} role="group" aria-label="期间走势图，左右方向键查看每日数值，Escape 清除" onBlur={() => setIndex(null)} onKeyDown={e => {
          if (e.key === 'Escape') {setIndex(null); return;}
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {e.preventDefault(); setIndex(i => e.key === 'Home' ? 0 : e.key === 'End' ? points.length - 1 : Math.max(0, Math.min(points.length - 1, (i ?? points.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1))));}
        }}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{width:300,height:220}}><AreaChart data={points} margin={{top: 8, right: 4, bottom: 2, left: 0}} accessibilityLayer={false} onMouseMove={s => {if (s.activeTooltipIndex != null) setIndex(Number(s.activeTooltipIndex));}} onMouseLeave={() => setIndex(null)}>
            <CartesianGrid vertical={false} stroke="#e6eaf2"/><XAxis dataKey="timestamp" type="number" domain={['dataMin', 'dataMax']} tickFormatter={n => {const d = new Date(n); return `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;}} minTickGap={48} axisLine={false} tickLine={false} tick={{fill: '#64718a', fontSize: 12}}/>
            <YAxis orientation="right" domain={['auto', 'auto']} width={70} axisLine={false} tickLine={false} tick={{fill: '#64718a', fontSize: 12}} tickFormatter={v => mode === 'nav' ? Number(v).toLocaleString('en-US', {maximumFractionDigits: 0}) : Number(v).toFixed(1) + '%'}/>
            <Tooltip content={() => null}/><Area dataKey="value" type="linear" stroke="#4c62e5" strokeWidth={2} fill="#ecefff" fillOpacity={0.65} dot={points.length === 1} activeDot={{r: 4}} isAnimationActive={false} connectNulls={false}/>
          </AreaChart></ResponsiveContainer>
        </div>
      </> : <div className="report-chart-empty">暂无可用的期间走势</div>}
    </section>
    <section className="report-income"><div className="report-section-heading"><h2>本期收支</h2><span>折合 {currency || 'USD'}</span></div>
      {o.income.map(item => <Button variant="bare" key={item.key} className="report-income-row" onClick={() => onIncome(item.key)}>
        <span>{item.label}</span><meter className={item.amount === null ? '' : color(item.amount)} aria-hidden="true" value={Math.abs(Number(item.amount || 0))} min={0} max={Math.max(1, ...o.income.map(i => Math.abs(Number(i.amount || 0))))}/>
        <strong className={item.amount === null ? '' : color(item.amount)} title={item.issue || undefined}>{item.amount === null ? '—' : signed(item.amount)}<small>{currency}</small></strong><ChevronRight size={16}/>
        {item.issue && <span className="report-income-issue">{item.issue}</span>}
      </Button>)}
    </section>
    <details className="report-method"><summary>口径说明</summary><p>期间收益与净资产按 IBKR 报表数据展示，净入金单独计算。TWR 连乘本期间日收益；MWR 使用 Modified Dietz，以日末资金流及自然日权重计算，均不年化。期初净资产 {o.opening === null ? '暂不可用' : money(o.opening) + ' ' + currency}。{o.openingDate && <>期初日 {date(o.openingDate)}，{o.openingBasis === 'previous-valuation' ? '来自图表快照的前次估值' : '按首个收益日前一自然日计权'}。</>}</p><p>收支分类不等于完整的投资收益分解。缺少日报、应计或字段时，相关指标不可用；报表历史价格与当前行情分开。</p></details>
  </div>;
}
