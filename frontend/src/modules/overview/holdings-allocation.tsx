import {useId, useState} from 'react';
import {Tooltip as InfoTooltip} from '@base-ui/react/tooltip';
import {Info} from 'lucide-react';
import {Cell, Pie, PieChart} from 'recharts';
import type {AllocationSummary} from '@backend/overview-allocation';
import {date, money} from '../shared/ui';
import './holdings-allocation.css';

const palette = ['#4c62e5', '#919df3', '#465773', '#b3c3e4', '#7388c4', '#9aabc7', '#c2cce0']
  .map((color, index) => `var(--analysis-holding-${index + 1}, ${color})`);
export function HoldingsAllocation({allocation}: {allocation?: AllocationSummary}) {
  const heading = useId();
  const infoTrigger = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const signed = allocation?.mode === 'signed';
  // Only the sector geometry uses magnitude. Amounts and NAV weights remain
  // the signed backend values, including short positions and liabilities.
  const items = allocation?.items.map((item, index) => ({...item, size: Math.abs(Number(item.value)),
    color: item.kind === 'cash' ? '#dbe2f0' : item.kind === 'accrual' ? '#a9b8d0' : palette[index % palette.length]})) || [];
  const activeId = hovered || selected;
  const active = items.find(item => item.id === activeId);
  return <section className="holdings-allocation" aria-labelledby={heading}>
    <div className="holdings-distribution-heading">
      <h2 id={heading}>持仓分布</h2>
      <p>基础币种 USD</p>
    </div>
    {allocation && allocation.mode !== 'unavailable' ? <>
      <div className="holdings-distribution-body">
        <div className="holdings-distribution-figure">
          <div className="holdings-distribution-donut" aria-label={`截至 ${date(allocation.date)}，持仓标的 ${allocation.securityCount} 只，现金不计入数量${signed ? '；扇区按各项市值绝对值绘制，列表为带符号的净资产占比' : ''}`}>
            <PieChart width={176} height={176} accessibilityLayer={false}>
              <Pie data={items} dataKey="size" nameKey="label" cx="50%" cy="50%" innerRadius={61} outerRadius={86}
                startAngle={90} endAngle={-270} stroke="#fff" strokeWidth={2} isAnimationActive={false}
                onMouseEnter={(_item, index) => setHovered(items[index]?.id || null)} onMouseLeave={() => setHovered(null)}>
                {items.map(item => <Cell key={item.id} fill={item.color} opacity={!activeId || item.id === activeId ? 1 : .45}/>)}</Pie>
            </PieChart>
            <div className="holdings-distribution-center" aria-hidden="true">
              <span>{active ? active.label : '持仓标的'}</span>
              {active ? <strong className="holdings-distribution-active-weight">{money(active.weight!, 1)}<small>%</small></strong>
                : <strong>{allocation.securityCount}<small>只</small></strong>}
            </div>
          </div>
          <div className="holdings-distribution-readout" role="status" aria-live="polite" aria-atomic="true">
            {active && <><span className="sr-only">{active.label}，占净资产 {money(active.weight!, 1)}%，</span><span>市值</span><strong>{money(active.value)} <small>USD</small></strong></>}
          </div>
        </div>
        <ul className="holdings-distribution-legend" aria-label="占净资产比例">
          {items.map(item => <li key={item.id}>
            <button type="button" onFocus={() => {setSelected(item.id); setHovered(null);}} onBlur={() => setSelected(null)}
              onMouseEnter={() => setHovered(item.id)} onMouseLeave={() => setHovered(null)}
              onClick={() => setSelected(item.id)} onKeyDown={event => {if (event.key === 'Escape') {setSelected(null); setHovered(null);}}}
              aria-label={`${item.label}，占净资产 ${money(item.weight!, 1)}%，${money(item.value)} USD`}
              data-selected={activeId === item.id || undefined}>
              <i className="holdings-distribution-dot" style={{background: item.color}} aria-hidden="true"/>
              <span className="holdings-distribution-name">{item.label}</span>
              <span className="holdings-distribution-weight">{money(item.weight!, 1)}%</span>
            </button>
          </li>)}
        </ul>
      </div>
      {allocation.issue && <div className="holdings-distribution-info">
        <InfoTooltip.Root open={infoOpen} onOpenChange={setInfoOpen} triggerId={infoTrigger}>
          <InfoTooltip.Trigger id={infoTrigger} className="holdings-distribution-info-button"
            aria-label="持仓分布口径说明" delay={120} closeDelay={100} closeOnClick={false} onClick={() => setInfoOpen(true)}>
            <Info size={15} aria-hidden="true"/>
          </InfoTooltip.Trigger>
          <InfoTooltip.Portal>
            <InfoTooltip.Positioner side="top" align="start" sideOffset={8} collisionPadding={12} className="holdings-distribution-info-positioner">
              <InfoTooltip.Popup className="holdings-distribution-info-popup">
                {allocation.issue}
                {signed && <span>环图按各项市值的绝对值展示规模；列表仍显示占净资产的正负比例。</span>}
              </InfoTooltip.Popup>
            </InfoTooltip.Positioner>
          </InfoTooltip.Portal>
        </InfoTooltip.Root>
      </div>}
    </> : <p className="holdings-distribution-empty" role="status">{allocation?.issue || '持仓分布暂不可用'}</p>}
  </section>;
}
