'use client';
import {useState} from 'react';
import {ArrowDownLeft, ArrowUpRight, Clock3, RotateCcw} from 'lucide-react';
import {type Data, dec, money, signed, date, color, typeName, Empty} from '../shared/ui';
import {ALL_CURRENCIES, CurrencyFilter, FilterSelect} from '../shared/filter-select';
import {Button, Pagination} from '../shared/controls';
import './cash.css';

const ALL_TYPES = '全部流水';

export function Cash({data}: {data: Data}) {
  const latest = data.days.at(-1)!;
  const [ccy, setCcy] = useState(ALL_CURRENCIES);
  const [type, setType] = useState(ALL_TYPES);
  const [page, setPage] = useState(1);
  const rows = [...data.cashEvents].reverse().filter(event =>
    (ccy === ALL_CURRENCIES || event.currency === ccy) && (type === ALL_TYPES || event.type === type));
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / 20)));
  const hasFilters = ccy !== ALL_CURRENCIES || type !== ALL_TYPES;
  const currencies = [...new Set([...latest.cash.map(cash => cash.currency), ...data.cashEvents.map(event => event.currency)])]
    .sort((a, b) => a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b));
  const typeOptions = [
    {value: ALL_TYPES, label: ALL_TYPES},
    ...[...new Set(data.cashEvents.map(event => event.type))].map(value => ({value, label: typeName[value] || value})),
  ];

  function clearFilters() {setCcy(ALL_CURRENCIES); setType(ALL_TYPES); setPage(1);}

  return <>
    <div className="metrics three cash-metrics">
      {[...latest.cash].sort((a, b) => a.currency === 'USD' ? -1 : b.currency === 'USD' ? 1 : a.currency.localeCompare(b.currency)).map(cash =>
        <section className="metric" key={cash.currency}>
          <div className="metric-top"><span className="currency-flag">{cash.currency === 'USD' ? '$' : cash.currency === 'HKD' ? 'HK$' : '€'}</span>{cash.currency} 现金<span className="badge neutral">原币</span></div>
          <div className="metric-value">{money(cash.balance)}<small>{cash.currency}</small></div>
          <div className="cash-breakdown"><div>已结算<strong>{money(cash.settled)}</strong></div><div>未结算<strong>{money(cash.unsettled)}</strong></div></div>
        </section>)}
    </div>
    <div className="info-note"><Clock3 size={16}/>交易日现金包含尚未结算的交易。当前口径：佣金在成交日扣除，本金与交易税按结算日计入。</div>
    <section className="panel cash-ledger">
      <div className="table-toolbar cash-ledger-toolbar">
        <div><div className="cash-ledger-heading"><h2>资金流水</h2><span className="cash-result-count" role="status">{rows.length} 条</span></div><p>包含成交收付、双币种换汇、入出金及费用</p></div>
        <div className="cash-filters" role="group" aria-label="资金流水筛选">
          <CurrencyFilter ariaLabel="资金币种" value={ccy} currencies={currencies} onValueChange={value => {setCcy(value); setPage(1);}}/>
          <FilterSelect label="类型" ariaLabel="流水类型" value={type} options={typeOptions} active={type !== ALL_TYPES}
            onValueChange={value => {setType(value); setPage(1);}}/>
        </div>
      </div>
      {hasFilters && <div className="cash-filter-summary"><span>当前筛选：{ccy} · {typeName[type] || type}</span>
        <Button variant="ghost" size="small" onClick={clearFilters}><RotateCcw size={13}/>清除筛选</Button></div>}
      <div className="table-scroll"><table aria-label="资金流水"><thead><tr><th>日期</th><th>类型 / 标的</th><th>币种</th><th>金额</th><th>结算日</th><th>来源标识</th></tr></thead>
        <tbody>{rows.slice((currentPage - 1) * 20, currentPage * 20).map((event, i) => <tr key={`${event.transactionID}-${event.currency}-${i}`}>
          <td>{date(event.date)}</td>
          <td><div className="cash-event"><span className={`event-icon ${dec(event.amount).gte(0) ? 'in' : 'out'}`}>{dec(event.amount).gte(0) ? <ArrowDownLeft size={16}/> : <ArrowUpRight size={16}/>}</span><div><strong>{typeName[event.type] || event.type}</strong>{event.symbol && <small>{event.symbol}</small>}</div></div></td>
          <td><span className="currency-label">{event.currency}</span></td><td className={color(event.amount)}>{signed(event.amount)}</td>
          <td>{date(event.settleDate || event.date)}</td><td className="source-id">{event.transactionID}</td>
        </tr>)}</tbody>
      </table>{!rows.length && <Empty>没有符合条件的资金流水</Empty>}</div>
      <Pagination label="资金流水分页" page={currentPage} total={rows.length} pageSize={20} onPageChange={setPage}/>
    </section>
    <section className="panel accrual-panel"><div><h2>净资产中的应计项</h2><p>尚未全部进入现金，单独列入账户净资产</p></div>
      <div><span>股息及费用应计</span><strong>{signed(latest.dividendAccrual)} USD</strong></div>
      <div><span>利息应计</span><strong>{signed(latest.interestAccrual)} USD</strong></div>
      <div><span>合计</span><strong>{signed(latest.accrual)} USD</strong></div>
    </section>
  </>;
}
