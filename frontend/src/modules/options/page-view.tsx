import type {OptionsData} from '@backend/ledger-view-types';
'use client';
import {useState} from 'react';
import {ArrowDown, ArrowUp, ChevronRight} from 'lucide-react';
import type {Row} from '@backend/accounting';
import {Button, SegmentedControl, Pagination} from '../shared/controls';
import {dec, money, signed, date, quantity, color, Empty} from '../shared/ui';
import {holdingQuote} from '../positions/quote-presentation';
import type {MarketState} from '../shared/market-panel';
import {OptionsMetrics} from './summary';
import {contractNumber, optionName} from './contract-label';
import {EarningsMarker} from './earnings';
import {useOptionEarnings} from './use-earnings';
import {StrikeDistanceMarker} from './strike-distance';
import {useStrikeDistance} from './use-strike-distance';
import './options.css';

const price = (value: string | ReturnType<typeof dec> | null) => value === null ? '—' : dec(value).toNumber().toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 4});
const PAGE_SIZE = 20;
export function Options({data, market, onDetail}: {data: OptionsData; market: MarketState; onDetail: (row: Row) => void}) {
  const [status, setStatus] = useState('持有中'), [kind, setKind] = useState('全部');
  const [ascending, setAscending] = useState(true), [page, setPage] = useState(1);
  const latest = data.latest;
  const holdings = new Map(latest.positions.filter(p => p.assetCategory === 'OPT').map(p => [p.conid, p]));
  const open = data.options.filter(o => !dec(o.endingQuantity).isZero()), ended = status === '已结束';
  const filtered = data.options.filter(o => (ended ? dec(o.endingQuantity).isZero() : !dec(o.endingQuantity).isZero())
    && (kind === '全部' || o.putCall === (kind === 'Put' ? 'P' : 'C')))
    .sort((a, b) => (ascending ? 1 : -1) * (a.expiry || '').localeCompare(b.expiry || '') || a.conid.localeCompare(b.conid));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)));
  const shown = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const earnings = useOptionEarnings(data.snapshotId, ended ? [] : shown.map(o => o.conid));
  const distance = useStrikeDistance(data.snapshotId, ended ? [] : shown.map(o => o.conid));
  const distanceScope = [data.snapshotId, status, kind, ascending, currentPage].join(':');
  const endedLabel = (o: Row) => dec(o.transferredToStock || '0').gt(0) ? '已指派'
    : data.events.some(e => e.conid === o.conid && e.transactionType === 'Expiration') ? '已到期' : '已平仓';
  return <div className="options-view">
    <OptionsMetrics key={data.snapshotId} summary={data.optionsSummary} holdings={holdings} onDetail={onDetail}/>
    <section className="options-contracts" aria-label="期权合约">
      <div className="options-tabs"><SegmentedControl label="期权状态" value={status} onValueChange={next => {setStatus(next); setPage(1);}} options={[
        {value: '持有中', label: '持有中', count: open.length}, {value: '已结束', label: '已结束', count: data.options.length - open.length},
      ]}/></div>
      <div className="options-toolbar">
        <SegmentedControl label="期权类型" value={kind} onValueChange={next => {setKind(next); setPage(1);}} options={['全部', 'Put', 'Call'].map(value => ({value, label: value}))}/>
        <Button variant="bare" className="options-sort" onClick={() => {setAscending(!ascending); setPage(1);}} aria-label={`到期日${ascending ? '升序' : '降序'}，点击切换`}>
          到期日{ascending ? <ArrowUp size={15}/> : <ArrowDown size={15}/>}</Button>
      </div>
      <div className="table-scroll options-scroll" role="region" aria-label="期权合约列表" tabIndex={0}>
        <table className="options-table"><thead><tr><th scope="col">合约</th>
          {ended ? <><th scope="col">权利金净收款</th><th scope="col">累计已实现</th><th scope="col">状态</th></> : <><th scope="col">参考价</th><th scope="col">成本价</th><th scope="col">数量（张）</th></>}
          <th scope="col" aria-sort={ascending ? 'ascending' : 'descending'}>到期日</th><th scope="col">{ended ? '转入股票权利金' : '持仓盈亏'}</th><th scope="col"><span className="sr-only">详情</span></th></tr></thead>
          <tbody>{shown.map(o => {
            const p = holdings.get(o.conid), quote = p ? holdingQuote(p, data.snapshotId, latest.date, market) : null;
            const average = data.averageCosts?.byConid[o.conid];
            return <tr key={o.conid} tabIndex={0} aria-label={`查看 ${optionName(o)} ${date(o.expiry)} ${o.currency} 明细`}
              onClick={() => onDetail(o)} onKeyDown={event => {if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {event.preventDefault(); onDetail(o);}}}>
              <td className="option-contract"><strong>{optionName(o)}</strong><small>{o.currency} ×{contractNumber(o.multiplier)}</small>
                {!ended && <StrikeDistanceMarker key={distanceScope + ':' + o.conid} item={distance.items[o.conid]} error={distance.error} loading={distance.loading}
                  contractLabel={`${optionName(o)} ${date(o.expiry)} ${o.currency}`} reload={distance.reload}/>}</td>
              {ended ? <>
                <td><span className="option-cell-label">权利金净收款</span>{money(o.netPremiumCash)}</td>
                <td className={color(o.realized)}><span className="option-cell-label">累计已实现</span>{signed(o.realized)}</td>
                <td><span className="option-cell-label">状态</span><span className="option-ended-state">{endedLabel(o)}</span></td>
              </> : <>
                <td title={quote?.title}><span className="option-cell-label">参考价</span>{price(quote?.value ?? null)}<small className={quote?.live ? 'quote-live' : ''}>{quote?.label || '暂无报价'}</small>{quote?.asOf && <small>{quote.asOf}</small>}</td>
                <td title={average?.issue || '按当前持仓的成交加权平均成本'}><span className="option-cell-label">成本价</span>{price(average?.unitPrice ?? null)}</td>
                <td><span className="option-cell-label">数量（张）</span>{quantity(o.endingQuantity)}</td>
              </>}
              <td><span className="option-cell-label">到期日</span>{date(o.expiry) || '—'}{!ended && <EarningsMarker item={earnings.items[o.conid]} error={earnings.errors[o.conid]}/>}</td>
              <td className={ended || average?.unrealized == null ? '' : color(average.unrealized)}><span className="option-cell-label">{ended ? '转入股票权利金' : '持仓盈亏'}</span>{ended ? money(o.transferredToStock || '0') : average?.unrealized == null ? '—' : signed(average.unrealized)}</td>
              <td className="option-chevron"><ChevronRight size={16} aria-hidden="true"/></td>
            </tr>;
          })}</tbody></table>
        {!shown.length && <Empty>{kind === '全部' ? `暂无${ended ? '已结束' : '持有中'}的期权` : `暂无${ended ? '已结束' : '持有中'}的 ${kind} 合约`}</Empty>}
      </div>
      {filtered.length > PAGE_SIZE ? <Pagination page={currentPage} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} label="期权合约分页"/> : <div className="options-count" role="status">{filtered.length} 个合约</div>}
    </section>
  </div>;
}
