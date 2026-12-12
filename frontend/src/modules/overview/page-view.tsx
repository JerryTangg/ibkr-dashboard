import type {OverviewData} from '@backend/ledger-view-types';
import {Button} from '../shared/controls';
import {useState} from 'react';
import {ArrowRight} from 'lucide-react';
import type {Day, Row} from '@backend/accounting';
import type {ReturnMethod} from '@backend/performance';
import {type Tab, dec, money, signed, color, company} from '../shared/ui';
import {AssetChart} from './asset-chart';
import {HoldingsAllocation} from './holdings-allocation';
import './overview.css';
import {parseChartEntry} from '../reports/chart-entry';

export function Overview({data, latest, onTab, onDetail, search = ''}: {
  data: OverviewData; latest: Day; onTab: (tab: Tab) => void; onDetail: (row: Row) => void; search?: string;
}) {
  const [returnMethod, setReturnMethod] = useState<ReturnMethod>(() => parseChartEntry(search)?.method || 'twr');
  const returnValue = returnMethod === 'twr' ? latest.cumulativeTwr
    : data.performance?.points.find(point => point.date === latest.date)?.mwr ?? null;
  const profit = data.performance?.periodProfit ?? null;
  const stocks = latest.positions.filter(p => p.assetCategory === 'STK')
    .sort((a, b) => dec(b.baseValue).cmp(a.baseValue)).slice(0, 4);

  return <div className="portfolio-overview">
    <section className="account-performance" aria-label="账户表现">
      <div className="account-figure principal">
        <h2>账户净资产</h2>
        <div className="account-number">${money(latest.nav)}</div>
      </div>
      <div className="account-figure">
        <h2>累计收益</h2>
        <div className={'account-number ' + (profit === null ? '' : color(profit))}>
          {profit === null ? '—' : <>{dec(profit).gte(0) ? '+' : '−'}${money(dec(profit).abs())}</>}
        </div>
      </div>
      <div className="account-figure">
        <h2>累计收益率 <span>{returnMethod.toUpperCase()}</span></h2>
        <div className={'account-number ' + (returnValue === null ? '' : color(returnValue))}>{returnValue === null ? '—' : signed(returnValue) + '%'}</div>
      </div>
    </section>

    <AssetChart data={data} returnMethod={returnMethod} onReturnMethodChange={setReturnMethod} search={search}/>

    <HoldingsAllocation allocation={data.allocation}/>

    <section className="overview-holdings" aria-labelledby="holdings-heading">
      <div className="overview-section-heading">
        <h2 id="holdings-heading">持仓盈亏</h2>
        <Button variant="primary" onClick={() => onTab('positions')}>查看全部持仓<ArrowRight size={16}/></Button>
      </div>
      <div className="overview-table-scroll">
        <table className="overview-holdings-table" aria-label="主要股票与 ETF 的日终持仓盈亏">
          <thead><tr><th>标的</th><th>市值</th><th title="当前持仓按平均成本计算">未实现盈亏</th><th>仓位</th></tr></thead>
          <tbody>{stocks.map(position => <tr key={position.conid} tabIndex={0}
            aria-label={'查看 ' + position.symbol + ' 持仓明细'}
            onClick={() => onDetail(position)}
            onKeyDown={event => {if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); onDetail(position);}}}>
            <td><strong>{position.currency === 'HKD' && /^\d+$/.test(position.symbol) ? position.symbol.padStart(5, '0') : position.symbol}</strong><span className="holding-company">{company(position.symbol,position.description)}</span></td>
            <td>{money(position.value)} <span className="amount-currency">{position.currency}</span></td>
            <td className={data.averageCosts?.byConid[position.conid]?.unrealized == null ? '' : color(data.averageCosts.byConid[position.conid].unrealized!)}>{data.averageCosts?.byConid[position.conid]?.unrealized == null ? '—' : signed(data.averageCosts.byConid[position.conid].unrealized!)} <span className="amount-currency">{position.currency}</span></td>
            <td>{dec(latest.nav).isZero() ? '—' : money(dec(position.baseValue).div(latest.nav).times(100), 1) + '%'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {!stocks.length && <p className="overview-no-holdings">当前没有股票或 ETF 持仓。可在全部持仓中查看期权。</p>}
    </section>
  </div>;
}
