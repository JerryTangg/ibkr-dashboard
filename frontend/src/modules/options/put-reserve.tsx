import type {RefObject} from 'react';
import {ChevronRight, ChevronUp} from 'lucide-react';
import type {Position, Row} from '@backend/accounting';
import type {OptionCurrencyComparison, PutReserveRow} from '@backend/options-summary';
import {date, money} from '../shared/ui';
import {contractNumber, optionName} from './contract-label';
import {CurrencyCash} from './currency-cash';

type Props = {
  rows: PutReserveRow[]; total: string | null; asOf: string; pending: number;
  comparison: OptionCurrencyComparison | null | undefined;
  holdings: Map<string, Position>; titleRef: RefObject<HTMLHeadingElement | null>;
  onDetail: (row: Row) => void; onClose: () => void;
};

export function PutReserve({rows, total, asOf, pending, comparison, holdings, titleRef, onDetail, onClose}: Props) {
  const labels = new Map<string, number>();
  for (const row of rows) {
    const position = holdings.get(row.conid);
    if (position) {
      const label = row.expiry + ':' + optionName(position);
      labels.set(label, (labels.get(label) ?? 0) + 1);
    }
  }
  return <section className={'put-reserve' + (rows.length > 0 ? ' put-reserve-has-comparison' : '')} id="put-reserve" aria-labelledby="put-reserve-title"
    onKeyDown={event => {if (event.key === 'Escape') {event.preventDefault(); onClose();}}}>
    <div className="put-reserve-heading">
      <div><h2 id="put-reserve-title" tabIndex={-1} ref={titleRef}>Put 接货预留</h2>
        <p>截至 {date(asOf)} <span>·</span> {rows.length} 个合约</p></div>
      <button type="button" className="put-reserve-close" aria-label="收起 Put 接货预留" onClick={onClose}>收起 <ChevronUp size={16}/></button>
    </div>
    <div className="put-reserve-total"><div><span>预留合计</span><strong>{total === null ? '—' : money(total)} <small>USD</small></strong></div>
      {pending > 0 && <p>{pending} 个合约待核对</p>}</div>
    {rows.length > 0 && <CurrencyCash comparison={comparison}/>}
    {rows.length === 0 ? <p className="put-reserve-empty">当前没有需要预留现金的合约</p> :
      <ul className="put-reserve-list">{rows.map((row, index) => {
        const position = holdings.get(row.conid);
        const name = position ? optionName(position) : '合约 ' + row.conid;
        return <li key={row.conid}>
          {(!index || rows[index - 1].expiry !== row.expiry) &&
            <h3>{row.expiry ? date(row.expiry) + ' 到期' : '到期日待核对'}</h3>}
          <button type="button" className="put-reserve-row" disabled={!position}
            onClick={event => {event.currentTarget.focus({preventScroll: true}); if (position) onDetail(position);}}>
            <span className="put-reserve-contract"><strong>{name}</strong>
              {position && <small>卖出 {contractNumber(position.quantity, true)} 张 <span>·</span> 乘数 ×{contractNumber(position.multiplier)}</small>}
              {(labels.get(row.expiry + ':' + name) ?? 0) > 1 && <small>合约 ID {row.conid}</small>}</span>
            <span className="put-reserve-amount">
              {row.issue ? <><b className="put-reserve-issue">待核对</b><small className="put-reserve-reason">{row.issue}</small>
                {row.nativeAmount !== null && <small>原币 {money(row.nativeAmount)} {position?.currency} · 折合 — USD</small>}</>
                : <><b>{row.usdAmount === null ? '—' : money(row.usdAmount)} USD</b>
                  {row.nativeAmount !== null && <small>原币 {money(row.nativeAmount)} {position?.currency}</small>}</>}
            </span>
            <ChevronRight size={16} aria-hidden="true"/><span className="sr-only">查看合约明细</span>
          </button>
        </li>;
      })}</ul>}
  </section>;
}
