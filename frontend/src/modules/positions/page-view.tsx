'use client';
import {useState} from 'react';
import {ArrowDown, ArrowUp, ArrowUpDown, ChevronRight} from 'lucide-react';
import type {Position, Row} from '@backend/accounting';
import {Button, SearchField, SegmentedControl} from '../shared/controls';
import {CurrencyFilter} from '../shared/filter-select';
import {type Data, dec, total, money, signed, date, quantity, color, company, Empty} from '../shared/ui';
import {displaySymbol, positionRatios, sortPositions, type PositionSort} from './presentation';
import {holdingQuote} from './quote-presentation';
import type {MarketState} from '../shared/market-panel';
import type {PositionAverageCosts} from '@backend/position-average-cost';
import {CashBalances} from '../cash/balances';
import './positions.css';

function price(value: string | ReturnType<typeof dec> | null) {
  return value === null ? '—' : dec(value).toNumber().toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 4});
}

export function PositionTable({positions, nav, snapshotId, reportDate, market, averageCosts, sort, onSort, onDetail}: {
  positions: Position[]; nav: string;
  snapshotId: string; reportDate: string; market: MarketState; averageCosts: PositionAverageCosts['byConid'];
  sort: {key: PositionSort; direction: 'asc' | 'desc'}; onSort: (key: PositionSort) => void; onDetail: (row: Row) => void;
}) {
  function heading(key: PositionSort, label: string) {
    const active = sort.key === key;
    return <th scope="col" aria-sort={active ? sort.direction === 'asc' ? 'ascending' : 'descending' : 'none'}>
      <Button variant="bare" className={'holding-sort ' + (active ? 'is-sorted' : '')} onClick={() => onSort(key)} aria-label={'按' + label + '排序'}>
        <span>{label}</span>{active ? sort.direction === 'asc' ? <ArrowUp size={12}/> : <ArrowDown size={12}/> : <ArrowUpDown size={12}/>}</Button>
    </th>;
  }
  return <div className="table-scroll holdings-scroll" role="region" aria-label="持仓列表，可横向滚动" tabIndex={0}><table className="holdings-table" aria-label="持仓列表">
    <thead><tr>{heading('symbol', '名称 / 代码')}<th scope="col">参考价</th><th scope="col" title="按成交加权计算，包含交易费用">持仓均价</th>{heading('quantity', '持仓数量')}{heading('baseValue', '持仓市值')}{heading('unrealized', '持仓盈亏')}{heading('weight', '仓位')}<th scope="col"><span className="sr-only">详情</span></th></tr></thead>
    <tbody>{positions.map(p => {
      const ratios = positionRatios(p, nav), option = p.assetCategory === 'OPT';
      const quote = holdingQuote(p, snapshotId, reportDate, market);
      const averagePrice = averageCosts[p.conid]?.unitPrice ?? null;
      const fifoPrice = ratios.fifoUnitCost;
      const differsFromReport = averagePrice !== null && fifoPrice !== null && price(averagePrice) !== price(fifoPrice);
      return <tr key={p.conid} onClick={() => onDetail(p)} tabIndex={0} onKeyDown={event => {if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); onDetail(p);}}} aria-label={'查看 ' + p.symbol + ' 持仓明细'}>
        <td className="holding-name"><div className="instrument"><div>
          <div className="holding-symbol"><strong>{option ? p.underlyingSymbol + ' ' + p.strike + ' ' + (p.putCall === 'P' ? 'PUT' : 'CALL') : displaySymbol(p)}</strong><span className="holding-currency">{p.currency}</span></div>
          <span title={p.description}>{option ? date(p.expiry) + ' 到期 · ×' + p.multiplier : company(p.symbol, p.description)}</span>
        </div></div></td>
        <td className="holding-quote" title={quote.title}><span className="holding-cell-label">参考价</span><strong>{price(quote.value)}</strong><small className={quote.live ? 'quote-live' : ''}>{quote.label}</small>{quote.asOf && <small>{quote.asOf}</small>}</td>
        <td title={averageCosts[p.conid]?.issue || '按成交加权计算，包含交易费用；盈亏使用报表 FIFO 口径'}><span className="holding-cell-label">持仓均价</span><strong>{price(averagePrice)}</strong>{differsFromReport && <small>FIFO {price(fifoPrice)}</small>}</td>
        <td><span className="holding-cell-label">持仓数量</span><strong>{quantity(p.quantity)}<span className="holding-unit">{option ? '张' : '股'}</span></strong></td>
        <td><span className="holding-cell-label">持仓市值</span><strong>{money(p.value)}</strong></td>
        <td><span className="holding-cell-label">持仓盈亏</span><strong className={color(p.unrealized)}>{signed(p.unrealized)}</strong><small className={ratios.returnPercent === null ? '' : color(ratios.returnPercent)}>{ratios.returnPercent === null ? '—' : signed(ratios.returnPercent) + '%'}</small></td>
        <td className="holding-allocation"><span className="holding-cell-label">仓位</span><span className="holding-weight">{ratios.weight === null ? '—' : money(ratios.weight, 1) + '%'}</span></td>
        <td className="holding-arrow"><ChevronRight size={15} aria-hidden="true"/></td>
      </tr>;
    })}</tbody>
  </table>{!positions.length && <Empty>没有符合条件的持仓</Empty>}</div>;
}

export function Positions({data, market, onDetail, onCashActivity}: {data: Data; market: MarketState; onDetail: (position: Row) => void; onCashActivity: () => void}) {
  const [filter, setFilter] = useState('全部'), [currency, setCurrency] = useState('全部币种'), [query, setQuery] = useState('');
  const [sort, setSort] = useState<{key: PositionSort; direction: 'asc' | 'desc'}>({key: 'baseValue', direction: 'desc'});
  const latest = data.days.at(-1)!;
  const positions = sortPositions(latest.positions.filter(p => (filter === '全部' || (filter === '期权' ? p.assetCategory === 'OPT' : p.assetCategory === 'STK'))
    && (currency === '全部币种' || p.currency === currency)
    && [p.symbol, displaySymbol(p), p.description, p.underlyingSymbol].join(' ').toLowerCase().includes(query.trim().toLowerCase())), sort.key, sort.direction);
  const unrealized = total(latest.positions.map(p => dec(p.unrealized).times(p.fxRateToBase)));
  const filtered = currency !== '全部币种' || !!query;
  return <div className="positions-view">
    <section className="holdings-summary" aria-label="持仓概况">
      <div><h2>持仓市值 <span>USD</span></h2><strong>{money(latest.positionsBase)}</strong></div>
      <div><h2>持仓盈亏 <span>USD</span></h2><strong className={color(unrealized)}>{signed(unrealized)}</strong></div>
    </section>
    <section className="panel holdings-panel">
      <div className="table-toolbar"><SegmentedControl label="持仓类型" value={filter} onValueChange={setFilter} options={['全部', '股票与 ETF', '期权'].map(value => ({value, label: value, count: latest.positions.filter(p => value === '全部' || (value === '期权' ? p.assetCategory === 'OPT' : p.assetCategory === 'STK')).length}))}/><div className="table-tools"><SearchField label="搜索持仓" placeholder="搜索代码或名称" value={query} onValueChange={setQuery}/><CurrencyFilter ariaLabel="按币种筛选" value={currency} onValueChange={setCurrency} currencies={[...new Set(latest.positions.map(p => p.currency))]}/></div></div>
      {filtered && <div className="holdings-filter-state"><span>找到 {positions.length} 个持仓</span><Button variant="ghost" size="small" onClick={() => {setFilter('全部'); setCurrency('全部币种'); setQuery('');}}>清除筛选</Button></div>}
      <PositionTable positions={positions} nav={latest.nav} snapshotId={data.snapshotId} reportDate={latest.date} market={market} averageCosts={data.positionAverageCosts?.byConid || {}} sort={sort} onSort={key => setSort(current => ({key, direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc'}))} onDetail={onDetail}/>
      <div className="table-footer"><span role="status">共 {positions.length} 个持仓</span><span>均价按成交加权；盈亏按报表 FIFO</span></div>
    </section>
    <div id="cash" className="holdings-cash"><CashBalances latest={latest} onActivity={onCashActivity}/></div>
  </div>;
}
