'use client';
import type {DetailData} from '@backend/ledger-view-types';
import type {PageReader} from '../data/page-reader';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {FileCheck2, X} from 'lucide-react';
import type {Row} from '@backend/accounting';
import {Button} from './controls';
import {positionRatios} from '../positions/presentation';
import {contractNumber, optionName} from '../options/contract-label';
import {ContractEarningsDetail} from '../options/earnings';
import {dec, money, signed, date, quantity, color, company, Logo} from './ui';
import './position-detail.css';

function DetailBody({row, data, hideAsOf = false}: {row: Row; data: DetailData; hideAsOf?: boolean}) {
  const isOption = row.assetCategory === 'OPT';
  const latest = data.latest;
  const position = latest.positions.find(p => p.conid === row.conid);
  const average = data.averageCosts?.byConid[row.conid];
  const ratios = position ? positionRatios(position, latest.nav) : null;
  const trades = data.trades;
  const option = data.option;
  return <>
      <div className="drawer-instrument">
        <Logo symbol={isOption ? row.underlyingSymbol || row.symbol || '期权' : row.symbol}/>
        <div>
          <h2 id="detail-title">{isOption ? optionName(row) : row.symbol}</h2>
          <p>{isOption ? `${date(row.expiry) || '—'} 到期 · 乘数 ×${contractNumber(row.multiplier)}` : company(row.symbol, row.description)}</p>
          <p className="detail-asof">{row.currency}{isOption && <> · 合约 ID {row.conid}</>}{!hideAsOf && <> · 数据截至 {date(latest.date)}</>}</p>
        </div>
      </div>
      <div className="detail-metrics">
        <div><span>{isOption ? '期权持仓盈亏' : '持仓盈亏'}</span><strong className={average?.unrealized == null ? '' : color(average.unrealized)}>{average?.unrealized == null ? '—' : signed(average.unrealized)}<small>{row.currency}</small></strong></div>
        <div><span>市值</span><strong>{position ? money(position.value) : '—'}<small>{row.currency}</small></strong></div>
      </div>
      <div className="detail-info">
        <div><span>持仓收益率</span><strong className={average?.returnPercent == null ? '' : color(average.returnPercent)}>{average?.returnPercent == null ? '—' : signed(average.returnPercent) + '%'}</strong></div>
        <div><span>仓位 · 占账户净资产</span><strong>{ratios?.weight == null ? '—' : money(ratios.weight, 1) + '%'}</strong></div>
        <div><span>当前数量</span><strong>{position ? isOption ? contractNumber(position.quantity) : quantity(position.quantity) : '—'} {isOption ? '张' : '股'}</strong></div>
        <div><span>成本价</span><strong>{average?.unitPrice == null ? '—' : money(average.unitPrice, 4)} {row.currency}</strong></div>
        <div><span>持仓成本</span><strong>{average?.costBasis == null ? '—' : money(average.costBasis)} {row.currency}</strong></div>
        {isOption && option && <>
          <div><span>权利金净收款</span><strong>{money(option.netPremiumCash)} {row.currency}</strong></div>
          <div><span>历史已实现收益 · 报表</span><strong className={color(option.realized)}>{signed(option.realized)} {row.currency}</strong></div>
          <div><span>转入股票的权利金</span><strong>{money(option.transferredToStock || 0)} {row.currency}</strong></div>
        </>}
      </div>
      {isOption && position && <ContractEarningsDetail snapshotId={data.snapshotId} conid={row.conid}/>}
      <div className="drawer-section">
        <h3>成交与生命周期 <span>{trades.length}</span></h3>
        {trades.map(trade => <div className="trade-event" key={trade.tradeID}>
          <span className="timeline-dot"/>
          <div>
            <div><strong>{trade.notes?.includes('A') ? '指派交割' : trade.transactionType === 'BookTrade' ? '到期 / 账务交割' : trade.buySell === 'BUY' ? '买入' : '卖出'} {quantity(trade.quantity)} {isOption ? '张' : '股'}</strong><span>{date(trade.reportDate)}</span></div>
            <p>价格 {money(trade.tradePrice, 4)} · 净现金 {signed(trade.netCash)} {trade.currency}</p>
            <p>佣金 {money(trade.ibCommission, 4)}</p>
            {!dec(trade.transferredPremium).isZero() && <p className="assignment-note">权利金 {money(trade.transferredPremium)} 转入股票成交 {data.assignments.find(a => a.optionTradeId === trade.tradeID)?.stockTradeId}</p>}
            {!dec(trade.assignmentPremiumAdjustment).isZero() && <p className="assignment-note">关联期权权利金 {money(trade.assignmentPremiumAdjustment)} 已记入历史交割报表</p>}
            <small>来源成交 ID {trade.tradeID}</small>
          </div>
        </div>)}
      </div>
      <div className="info-note compact"><FileCheck2 size={15}/>{average?.issue || '当前持仓成本、盈亏和收益率均按成交加权平均成本计算；历史已实现收益来自 IBKR 交易报表。'}</div>
  </>;
}

function DetailFrame({close,children}: {close:()=>void;children:ReactNode}) {
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
      if (event.key !== 'Tab') return;
      const controls = Array.from(document.querySelectorAll<HTMLElement>('.detail-drawer button:not(:disabled), .detail-drawer a[href], .detail-drawer [tabindex="0"]'));
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {event.preventDefault(); last?.focus();}
      else if (!event.shiftKey && document.activeElement === last) {event.preventDefault(); first?.focus();}
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey);
      if (previousFocus?.isConnected) previousFocus.focus({preventScroll: true});
    };
  }, [close]);

  useEffect(() => {
    // Capture the opener first. Then keep focus inside as retry/content replaces loading.
    const drawer = ref.current?.closest('.detail-drawer');
    if (drawer && !drawer.contains(document.activeElement)) ref.current?.focus();
  });

  return <div className="drawer-backdrop" onClick={close}>
    <section className="detail-drawer" role="dialog" aria-modal="true" aria-label="持仓明细" onClick={event=>event.stopPropagation()}>
      <div className="drawer-top"><span>持仓与收益明细</span><Button ref={ref} variant="ghost" size="icon" aria-label="关闭明细" onClick={close}><X size={20}/></Button></div>
      {children}
    </section>
  </div>;
}

export function Detail({row,snapshotId,reader,close,onChanged,hideAsOf}: {row:Row;snapshotId:string;reader:PageReader;close:()=>void;onChanged:()=>Promise<void>;hideAsOf?:boolean}) {
  const key=snapshotId+':'+row.conid;
  const [result,setResult]=useState<{key:string;data:DetailData|null;error:string}|null>(null);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setResult({key,data:null,error:''});
    reader.read<DetailData>(new URLSearchParams({view:'detail',conid:row.conid}),snapshotId,controller.signal)
      .then(data=>{if(!controller.signal.aborted)setResult({key,data,error:''});})
      .catch(error=>{
        if(controller.signal.aborted)return;
        setResult({key,data:null,error:error.message==='SNAPSHOT_CHANGED'?'账户数据已更新，请重新读取':error.message});
        if(error.message==='SNAPSHOT_CHANGED')void onChanged();
      });
    return()=>controller.abort();
  },[row.conid,snapshotId,key,reader,onChanged,retry]);
  const current=result?.key===key?result:null;
  return <DetailFrame close={close}>
    {current?.data ? <DetailBody row={row} data={current.data} hideAsOf={hideAsOf}/> : <div className="detail-state">
      <p role="status">{current?.error||'正在读取持仓明细…'}</p>
      {current?.error&&<Button variant="secondary" onClick={()=>setRetry(value=>value+1)}>重新读取</Button>}
    </div>}
  </DetailFrame>;
}
