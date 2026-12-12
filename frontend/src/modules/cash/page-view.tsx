'use client';
import type {CashData} from '@backend/ledger-view-types';
import type {PageReader} from '../data/page-reader';
import {useState,useEffect} from 'react';
import {ArrowDownLeft, ArrowLeft, ArrowUpRight, Clock3, RotateCcw} from 'lucide-react';
import {dec, money, signed, date, color, typeName, Empty} from '../shared/ui';
import {ALL_CURRENCIES, CurrencyFilter, FilterSelect} from '../shared/filter-select';
import {Button, Pagination} from '../shared/controls';
import {cashBalances} from './presentation';
import './cash.css';

const ALL_TYPES = '全部流水';

function CashSettlementDetails({data}: {data: CashData}) {
  const latest = data.latest;
  return <details className="cash-settlement"><summary>结算与应计明细</summary><div>
      <table className="cash-settlement-table" aria-label="现金结算明细"><thead><tr><th scope="col">币种</th><th scope="col">已结算</th><th scope="col">未结算</th></tr></thead>
        <tbody>{cashBalances(latest, true).filter(cash => !dec(cash.settled).isZero() || !dec(cash.unsettled).isZero()).map(cash => <tr key={cash.currency}><th scope="row">{cash.currency}</th><td>{money(cash.settled)}</td><td>{money(cash.unsettled)}</td></tr>)}</tbody>
      </table>
      <div className="info-note"><Clock3 size={16}/>交易日现金包含尚未结算的交易。佣金在成交日扣除，本金与交易税按结算日计入。</div>
      <section className="panel accrual-panel"><div><h2>净资产中的应计项</h2><p>尚未全部进入现金，单独列入账户净资产</p></div>
        <div><span>股息及费用应计</span><strong>{signed(latest.dividendAccrual)} USD</strong></div>
        <div><span>利息应计</span><strong>{signed(latest.interestAccrual)} USD</strong></div>
        <div><span>合计</span><strong>{signed(latest.accrual)} USD</strong></div>
      </section>
    </div></details>;
}

export function CashTransactions({snapshotId,reader,onChanged,onBack,origin}: {snapshotId:string;reader:PageReader;onChanged:()=>Promise<void>;onBack:()=>void;origin:'overview'|'positions'|'more'}) {
  return <div className="cash-transactions">
    <div className="cash-transactions-back"><Button variant="ghost" size="small" onClick={onBack}><ArrowLeft size={15}/>{origin==='positions'?'返回持仓':origin==='more'?'返回更多':'返回总览'}</Button></div>
    <CashActivity snapshotId={snapshotId} reader={reader} onChanged={onChanged}/>
  </div>;
}
function CashActivity({snapshotId,reader,onChanged}: {snapshotId:string;reader:PageReader;onChanged:()=>Promise<void>}) {
  const [ccy,setCcy]=useState(ALL_CURRENCIES),[type,setType]=useState(ALL_TYPES),[page,setPage]=useState(1),[retry,setRetry]=useState(0);
  const [result,setResult]=useState<{key:string;data:CashData|null;error:string}|null>(null);
  const key=[snapshotId,ccy,type,page,retry].join(':');
  useEffect(()=>{
    const controller=new AbortController();
    const query=new URLSearchParams({view:'cash',page:String(page)});
    if(ccy!==ALL_CURRENCIES) query.set('currency',ccy);
    if(type!==ALL_TYPES) query.set('type',type);
    reader.read<CashData>(query,snapshotId,controller.signal).then(data=>{if(!controller.signal.aborted)setResult({key,data,error:''});})
      .catch(error=>{if(controller.signal.aborted)return;if(error.message==='SNAPSHOT_CHANGED')void onChanged();else setResult({key,data:null,error:error.message});});
    return()=>controller.abort();
  },[snapshotId,ccy,type,page,retry,key,reader,onChanged]);
  if(result?.key!==key||!result.data) return <section className="panel"><p role="status">{result?.key===key&&result.error||'正在读取资金流水…'}</p>{result?.error&&<Button onClick={()=>setRetry(n=>n+1)}>重新读取</Button>}</section>;
  const data=result.data,rows=data.rows,currentPage=data.page,hasFilters=ccy!==ALL_CURRENCIES||type!==ALL_TYPES;
  const currencies=[...data.currencies].sort((a,b)=>a==='USD'?-1:b==='USD'?1:a.localeCompare(b));
  const typeOptions=[{value:ALL_TYPES,label:ALL_TYPES},...data.types.map(value=>({value,label:typeName[value]||value}))];
  function clearFilters() {setCcy(ALL_CURRENCIES); setType(ALL_TYPES); setPage(1);}

  return <><section className="panel cash-ledger">
      <div className="table-toolbar cash-ledger-toolbar">
        <div><div className="cash-ledger-heading"><h2>资金流水</h2><span className="cash-result-count" role="status">{data.total} 条</span></div><p>包含成交收付、双币种换汇、入出金及费用</p></div>
        <div className="cash-filters" role="group" aria-label="资金流水筛选">
          <CurrencyFilter ariaLabel="资金币种" value={ccy} currencies={currencies} onValueChange={value => {setCcy(value); setPage(1);}}/>
          <FilterSelect label="类型" ariaLabel="流水类型" value={type} options={typeOptions} active={type !== ALL_TYPES}
            onValueChange={value => {setType(value); setPage(1);}}/>
        </div>
      </div>
      {hasFilters && <div className="cash-filter-summary"><span>当前筛选：{ccy} · {typeName[type] || type}</span>
        <Button variant="ghost" size="small" onClick={clearFilters}><RotateCcw size={13}/>清除筛选</Button></div>}
      <div className="table-scroll"><table aria-label="资金流水" className="cash-ledger-table" role="table">
        <thead role="rowgroup"><tr role="row">
          <th scope="col">日期</th><th scope="col">类型 / 标的</th><th scope="col">币种</th>
          <th scope="col">金额</th><th scope="col">结算日</th><th scope="col">来源标识</th>
        </tr></thead>
        <tbody role="rowgroup">{rows.map((event, i) => <tr role="row" key={`${event.transactionID}-${event.currency}-${i}`}>
          <td role="cell" className="cash-date"><span className="cash-cell-label" aria-hidden="true">发生</span>{date(event.date)}</td>
          <td role="cell" className="cash-kind"><div className="cash-event"><span className={`event-icon ${dec(event.amount).gte(0) ? 'in' : 'out'}`} aria-hidden="true">{dec(event.amount).gte(0) ? <ArrowDownLeft size={16}/> : <ArrowUpRight size={16}/>}</span><div><strong>{typeName[event.type] || event.type}</strong>{event.symbol && <small>{event.symbol}</small>}</div></div></td>
          <td role="cell" className="cash-currency"><span className="currency-label">{event.currency}</span></td>
          <td role="cell" className={`cash-amount ${color(event.amount)}`}>{signed(event.amount)}</td>
          <td role="cell" className="cash-settled"><span className="cash-cell-label" aria-hidden="true">结算</span>{date(event.settleDate || event.date)}</td>
          <td role="cell" className="source-id"><span className="cash-cell-label" aria-hidden="true">来源</span>{event.transactionID}</td>
        </tr>)}</tbody>
      </table>{!rows.length && <Empty>没有符合条件的资金流水</Empty>}</div>
      <Pagination label="资金流水分页" page={currentPage} total={data.total} pageSize={20} onPageChange={setPage}/>
    </section><CashSettlementDetails data={data}/></>;
}
