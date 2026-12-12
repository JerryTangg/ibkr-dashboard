import {useEffect, useId, useRef, useState, type ReactNode, type Dispatch, type RefObject, type SetStateAction} from 'react';
import {Popover} from '@base-ui/react/popover';
import {ChevronRight, MoreHorizontal} from 'lucide-react';
import type {Position, Row} from '@backend/accounting';
import type {OptionEarnings, OptionsSummary} from '@backend/options-summary';
import {color, dec, money, signed} from '../shared/ui';
import {PutReserve} from './put-reserve';
import {optionName} from './contract-label';

function Metric({name, value, earnings = false, active, onActive, children, triggerRef, finalFocus}: {
  name: string; value: string | null; earnings?: boolean; active: string | null;
  onActive: Dispatch<SetStateAction<string | null>>; children: ReactNode;
  triggerRef?: RefObject<HTMLButtonElement | null>; finalFocus?: () => boolean | HTMLElement;
}) {
  const anchor = useRef<HTMLDivElement>(null), id = useId();
  const open = active === name;
  return <div className="options-metric" ref={anchor}>
    <Popover.Root open={open} triggerId={id} onOpenChange={next => onActive(current => next ? name : current === name ? null : current)}>
      <div className="options-metric-label"><h2>{name}</h2>
        <Popover.Trigger id={id} ref={triggerRef} className="options-more" openOnHover delay={120} closeDelay={240} aria-label={`查看${name}明细`}>
          <MoreHorizontal size={20} aria-hidden="true"/>
        </Popover.Trigger>
      </div>
      <strong className={'options-metric-value ' + (value !== null && (earnings || dec(value).lt(0)) ? color(value) : '')}>
        {value === null ? '—' : earnings ? signed(value) : money(value)}
      </strong>
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} side="bottom" align="start" sideOffset={12} collisionPadding={16} className="options-popover-positioner">
          <Popover.Popup className="options-popover" initialFocus={how => !!triggerRef && how === 'keyboard'} finalFocus={finalFocus}>
            <div className="options-popover-heading"><Popover.Title>{name === '剩余现金' ? '资金构成' : name}</Popover.Title><span>{name === '剩余现金' ? '折合 USD' : '按币种'}</span></div>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </div>;
}
function Earnings({data}: {data: OptionEarnings | undefined}) {
  if (!data || data.issue) return <p className="options-summary-issue">{data?.issue || '汇总暂不可用，请刷新数据'}</p>;
  return <dl className="options-breakdown">{data.currencies.length ? data.currencies.map(row => <div key={row.currency}><dt>{row.currency}</dt><dd className={color(row.amount)}>{signed(row.amount)}</dd></div>) : <div><dt>暂无期权收益</dt><dd>—</dd></div>}</dl>;
}
export function OptionsMetrics({summary, holdings, onDetail}: {
  summary: OptionsSummary | undefined; holdings: Map<string, Position>; onDetail: (row: Row) => void;
}) {
  const [active, setActive] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), title = useRef<HTMLHeadingElement>(null);
  const opening = useRef(false);
  const cash = summary?.cash;
  const rows = cash?.reserveRows;
  const unresolved = rows?.filter(row => row.issue !== null) ?? [];
  const deduction = cash?.putReserve == null ? '—' : dec(cash.putReserve).isZero() ? '0.00' : '−' + money(cash.putReserve);
  useEffect(() => {if (expanded) title.current?.focus();}, [expanded]);
  function showReserve() {
    opening.current = true;
    setExpanded(true); setActive(null);
    title.current?.focus();
  }
  return <><section className="options-summary" aria-label="期权概况">
    <Metric name="剩余现金" value={cash?.remaining ?? null} active={active} onActive={setActive} triggerRef={trigger}
      finalFocus={() => {
        if (!opening.current) return true;
        opening.current = false;
        return title.current ?? false;
      }}>
      {!cash ? <p className="options-summary-issue">汇总暂不可用，请刷新数据</p> : <>
        <dl className="options-breakdown">
          <div><dt title="已结算现金扣除待结算支出与应付利息">现金</dt><dd>{cash.amount === null ? '—' : money(cash.amount)}</dd></div>
          {cash.equivalents.map(p => <div key={p.symbol}><dt>{p.symbol} 市值</dt><dd>{money(p.amount)}</dd></div>)}
          {!rows && <div><dt>Put 接货预留</dt><dd>{deduction}</dd></div>}
        </dl>
        {rows && <button type="button" className="put-reserve-link" aria-expanded={expanded} aria-controls={expanded ? 'put-reserve' : undefined}
          onClick={showReserve}><span>Put 接货预留</span><strong>{unresolved.length ? unresolved.length + ' 个待核对' : deduction}</strong><ChevronRight size={15}/></button>}
        {unresolved.length > 0 && <ul className="put-reserve-attention" aria-label="待核对合约" tabIndex={unresolved.length > 2 ? 0 : undefined}>
          {unresolved.map(row => {
            const p = holdings.get(row.conid);
            return <li key={row.conid}><strong>{p ? optionName(p) : '合约 ' + row.conid}</strong><small>{row.issue}</small></li>;
          })}
        </ul>}
        {((cash.issue && (cash.amount === null || !unresolved.length)) || !rows) &&
          <p className="options-summary-issue">{cash.issue || '预留明细暂不可用'}</p>}
        <p className="options-popover-note">现金担保规划，不含保证金购买力</p>
      </>}
    </Metric>
    <Metric name="持仓盈亏" value={summary?.unrealized.amount ?? null} earnings active={active} onActive={setActive}><Earnings data={summary?.unrealized}/><p className="options-popover-note">当前持仓按平均成本计算 · 截至报表日</p></Metric>
    <Metric name="累计已实现" value={summary?.realized.amount ?? null} earnings active={active} onActive={setActive}><Earnings data={summary?.realized}/><p className="options-popover-note">历史已实现按交易报表计算 · 按收益确认日汇率折算</p></Metric>
    <span className="options-base-currency">折合 USD</span>
  </section>
    {expanded && summary && cash && rows && <PutReserve rows={rows} total={cash.putReserve} asOf={summary.asOf} pending={unresolved.length}
      comparison={cash.currencyComparison}
      holdings={holdings} titleRef={title} onDetail={onDetail} onClose={() => {setExpanded(false); trigger.current?.focus();}}/>}
  </>;
}
