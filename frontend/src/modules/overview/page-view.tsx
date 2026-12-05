import {Button} from '../shared/controls';
import {ArrowRight} from 'lucide-react';
import type {Day, Row} from '@backend/accounting';
import {type Data, type Tab, dec, total, money, signed, color, company} from '../shared/ui';
import {AssetChart} from './asset-chart';
import './overview.css';

export function Overview({data, latest, onTab, onDetail}: {
  data: Data; latest: Day; onTab: (tab: Tab) => void; onDetail: (row: Row) => void;
}) {
  // Display summaries of the verified API snapshot; accounting stays on the backend.
  const opening = dec(data.days[0].nav).minus(data.days[0].netFlow);
  const flows = total(data.days.map(day => day.netFlow));
  const profit = dec(latest.nav).minus(flows).minus(opening);
  const stocks = latest.positions.filter(p => p.assetCategory === 'STK')
    .sort((a, b) => dec(b.baseValue).cmp(a.baseValue)).slice(0, 4);

  return <div className="portfolio-overview">
    <section className="account-performance" aria-label="账户表现 · 日终账本">
      <div className="account-figure principal">
        <h2>账户净资产 <span>（日终账本）</span></h2>
        <div className="account-number">${money(latest.nav)}</div>
      </div>
      <div className="account-figure">
        <h2>期间收益 <span>（日终账本）</span></h2>
        <div className={'account-number ' + color(profit)}>{dec(profit).gte(0) ? '+' : '−'}${money(profit.abs())}</div>
      </div>
      <div className="account-figure">
        <h2>累计收益率 <span>（日终账本）</span></h2>
        <div className={'account-number ' + color(latest.cumulativeTwr)}>{signed(latest.cumulativeTwr)}%</div>
      </div>
    </section>

    <AssetChart data={data}/>

    <section className="overview-holdings" aria-labelledby="holdings-heading">
      <div className="overview-section-heading">
        <h2 id="holdings-heading">持仓盈亏</h2>
        <Button variant="primary" onClick={() => onTab('positions')}>查看全部持仓<ArrowRight size={16}/></Button>
      </div>
      <div className="overview-table-scroll">
        <table className="overview-holdings-table" aria-label="主要股票与 ETF 的日终持仓盈亏">
          <thead><tr><th>标的</th><th>市值 <span>· 原币</span></th><th>未实现盈亏</th><th>仓位</th></tr></thead>
          <tbody>{stocks.map(position => <tr key={position.conid} tabIndex={0}
            aria-label={'查看 ' + position.symbol + ' 持仓明细'}
            onClick={() => onDetail(position)}
            onKeyDown={event => {if (event.key === 'Enter' || event.key === ' ') {event.preventDefault(); onDetail(position);}}}>
            <td><strong>{position.currency === 'HKD' && /^\d+$/.test(position.symbol) ? position.symbol.padStart(5, '0') : position.symbol}</strong><span className="holding-company">{company(position.symbol,position.description)}</span></td>
            <td>{money(position.value)} <span className="amount-currency">{position.currency}</span></td>
            <td className={color(position.unrealized)}>{signed(position.unrealized)} <span className="amount-currency">{position.currency}</span></td>
            <td>{dec(latest.nav).isZero() ? '—' : money(dec(position.baseValue).div(latest.nav).times(100), 1) + '%'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {!stocks.length && <p className="overview-no-holdings">当前没有股票或 ETF 持仓。可在全部持仓中查看期权。</p>}
      <p className="overview-note">按日终市值排序，展示主要股票与 ETF · 金额按原币显示，仓位折合 USD · 点击持仓查看明细</p>
    </section>
  </div>;
}
