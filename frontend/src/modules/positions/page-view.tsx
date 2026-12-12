import type {PositionsData} from '@backend/ledger-view-types';
'use client';
import {useRef, useState} from 'react';
import {ArrowDown, ArrowUp, ArrowUpDown, ChevronRight} from 'lucide-react';
import type {Position, Row} from '@backend/accounting';
import type {PositionAverageCosts} from '@backend/position-average-cost';
import {Button, SearchField, SegmentedControl} from '../shared/controls';
import {ALL_CURRENCIES, CurrencyFilter} from '../shared/filter-select';
import {dec, money, signed, date, quantity, color, company, Empty} from '../shared/ui';
import {displaySymbol, filterPositions, positionRatios, sortPositions, type PositionSort} from './presentation';
import {holdingQuote} from './quote-presentation';
import type {MarketState} from '../shared/market-panel';
import {CashBalances} from '../cash/balances';
import './positions.css';

const categories = [
  {value: 'all', label: '全部'},
  {value: 'STK', label: '股票与 ETF'},
  {value: 'OPT', label: '期权'},
] as const;

function price(value: string | ReturnType<typeof dec> | null) {
  return value === null ? '—' : dec(value).toNumber().toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 4});
}

export function PositionTable({positions, nav, averageCosts, snapshotId, reportDate, market, sort, onSort, onDetail, emptyLabel = '没有符合条件的持仓'}: {
  positions: Position[]; nav: string;
  averageCosts?: PositionAverageCosts;
  emptyLabel?: string;
  snapshotId: string; reportDate: string; market: MarketState;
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
    <thead><tr>{heading('symbol', '名称 / 代码')}<th scope="col">参考价</th><th scope="col">成本价</th>{heading('quantity', '持仓数量')}{heading('baseValue', '持仓市值')}{heading('unrealized', '持仓盈亏')}{heading('weight', '仓位')}<th scope="col"><span className="sr-only">详情</span></th></tr></thead>
    <tbody>{positions.map(p => {
      const ratios = positionRatios(p, nav), average = averageCosts?.byConid[p.conid], option = p.assetCategory === 'OPT';
      const quote = holdingQuote(p, snapshotId, reportDate, market);
      return <tr key={p.conid} onClick={() => onDetail(p)} tabIndex={0} onKeyDown={event => {if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); onDetail(p);}}} aria-label={'查看 ' + p.symbol + ' 持仓明细'}>
        <td className="holding-name"><div className="instrument"><div>
          <div className="holding-symbol"><strong>{option ? p.underlyingSymbol + ' ' + p.strike + ' ' + (p.putCall === 'P' ? 'PUT' : 'CALL') : displaySymbol(p)}</strong><span className="holding-currency">{p.currency}</span></div>
          <span title={p.description}>{option ? date(p.expiry) + ' 到期 · ×' + p.multiplier : company(p.symbol, p.description)}</span>
        </div></div></td>
        <td className="holding-quote" title={quote.title}><span className="holding-cell-label">参考价</span><strong>{price(quote.value)}</strong><small className={quote.live ? 'quote-live' : ''}>{quote.label}</small>{quote.asOf && <small>{quote.asOf}</small>}</td>
        <td title={average?.issue || '按当前持仓的成交加权平均成本'}><span className="holding-cell-label">成本价</span><strong>{price(average?.unitPrice ?? null)}</strong></td>
        <td><span className="holding-cell-label">持仓数量</span><strong>{quantity(p.quantity)}<span className="holding-unit">{option ? '张' : '股'}</span></strong></td>
        <td><span className="holding-cell-label">持仓市值</span><strong>{money(p.value)}</strong></td>
        <td title={average?.issue || '按平均持仓成本计算，数据截至报表日'}><span className="holding-cell-label">持仓盈亏</span><strong className={average?.unrealized === null || !average ? '' : color(average.unrealized)}>{average?.unrealized == null ? '—' : signed(average.unrealized)}</strong><small className={average?.returnPercent == null ? '' : color(average.returnPercent)}>{average?.returnPercent == null ? '—' : signed(average.returnPercent) + '%'}</small></td>
        <td className="holding-allocation"><span className="holding-cell-label">仓位</span><span className="holding-weight">{ratios.weight === null ? '—' : money(ratios.weight, 1) + '%'}</span></td>
        <td className="holding-arrow"><ChevronRight size={15} aria-hidden="true"/></td>
      </tr>;
    })}</tbody>
  </table>{!positions.length && <Empty>{emptyLabel}</Empty>}</div>;
}

export function Positions({data, market, onDetail, onCashActivity}: {data: PositionsData; market: MarketState; onDetail: (position: Row) => void; onCashActivity: () => void}) {
  const [category, setCategory] = useState<typeof categories[number]['value']>('all');
  const [currency, setCurrency] = useState(ALL_CURRENCIES), [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [sort, setSort] = useState<{key: PositionSort; direction: 'asc' | 'desc'}>({key: 'baseValue', direction: 'desc'});
  const latest = data.latest;
  const {active, matches} = filterPositions(latest.positions, category === 'all' ? null : category, currency === ALL_CURRENCIES ? null : currency, query);
  const positions = sortPositions(matches, sort.key, sort.direction, data.averageCosts?.byConid);
  const unrealized = data.averageCosts?.totalUnrealizedBase ?? null;
  const countLabel = active ? `筛选结果 · ${positions.length} 个持仓` : `共 ${positions.length} 个持仓`;
  function clearFilters() {
    setCategory('all');
    setCurrency(ALL_CURRENCIES);
    setQuery('');
    searchInput.current?.focus();
  }
  return <div className="positions-view">
    <section className="holdings-summary" aria-label="全部持仓概况">
      <div><h2>全部持仓市值 <span>USD</span></h2><strong>{money(latest.positionsBase)}</strong></div>
      <div title={data.averageCosts?.issue || '按当前持仓平均成本计算，折合 USD'}><h2>全部持仓盈亏 <span>USD</span></h2><strong className={unrealized === null ? '' : color(unrealized)}>{unrealized === null ? '—' : signed(unrealized)}</strong></div>
    </section>
    <section className="panel holdings-panel">
      <div className="table-toolbar">
        <SegmentedControl label="持仓类型" value={category} onValueChange={setCategory} options={categories.map(item => ({
          ...item, count: item.value === 'all' ? latest.positions.length : latest.positions.filter(p => p.assetCategory === item.value).length,
        }))}/>
        <div className="table-tools">
          <SearchField inputRef={searchInput} label="搜索持仓" placeholder="搜索代码或名称" value={query} onValueChange={setQuery}/>
          <CurrencyFilter ariaLabel="按币种筛选" value={currency} onValueChange={setCurrency} currencies={[...new Set(latest.positions.map(p => p.currency))]}/>
        </div>
      </div>
      <div className={active ? 'holdings-filter-state' : 'sr-only'}>
        <span role="status" aria-atomic="true">{countLabel}</span>
        {active && <Button variant="ghost" size="small" onClick={clearFilters}>清除筛选</Button>}
      </div>
      <PositionTable positions={positions} nav={latest.nav} averageCosts={data.averageCosts} snapshotId={data.snapshotId} reportDate={latest.date} market={market} sort={sort} onSort={key => setSort(current => ({key, direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc'}))} onDetail={onDetail} emptyLabel={active ? '没有符合条件的持仓' : '暂无持仓'}/>
      <div className="table-footer">{!active && <span aria-hidden="true">{countLabel}</span>}<span>成本价、持仓盈亏和收益率按平均成本计算 · 截至 {date(latest.date)}</span></div>
    </section>
    <div id="cash" className="holdings-cash"><CashBalances latest={latest} onActivity={onCashActivity}/></div>
  </div>;
}
