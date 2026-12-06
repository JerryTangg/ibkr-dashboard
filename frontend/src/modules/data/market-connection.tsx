'use client';
import {ChevronDown, RefreshCw} from 'lucide-react';
import {Button} from '../shared/controls';
import type {MarketState} from '../shared/market-panel';
import {marketAvailability} from '../shared/market-presentation';

export function MarketConnection({market, hasAccountData}: {market: MarketState; hasAccountData: boolean}) {
  const {view, error, busy, now, refresh} = market;
  const {usable, stale} = marketAvailability(view, error, now);
  const unknown = !!error || stale;
  const reportOnly = !!view && view.positions.every(position => position.provider !== 'futu');
  const connected = usable && !!view?.providers.futu.connected;
  const label = !hasAccountData ? '等待账户数据' : unknown ? '状态未知' : !view ? '读取中'
    : reportOnly ? '无需连接' : connected ? '已连接' : '未连接';
  const message = !hasAccountData ? '添加账户数据后，可读取行情连接状态。'
    : unknown ? '暂时无法确认行情状态，请刷新重试。'
    : !view ? '正在读取连接状态…'
    : reportOnly ? '本期持仓使用 IBKR Flex 日终估价。'
    : !usable ? '本机行情采集器未连接。'
    : view.providers.futu.message;
  return <section id="market-connection" className="data-connection-panel" aria-labelledby="market-connection-heading">
    <div className="data-section-heading">
      <div><h2 id="market-connection-heading">行情连接</h2><p>持仓参考价优先使用富途报价，缺少报价时显示日报估价。</p></div>
      <Button variant="secondary" size="small" onClick={refresh} disabled={busy || !hasAccountData} aria-label="刷新连接状态">
        <RefreshCw size={14} className={busy ? 'spin' : ''}/>刷新状态
      </Button>
    </div>
    <ul className="data-provider-list" aria-label="行情来源">
      <li>
        <details className="data-provider-details">
          <summary aria-label={`富途 OpenD 连接详情，${label}`}>
            <span className="data-provider-info"><strong>富途 OpenD<ChevronDown className="data-provider-chevron" size={15} aria-hidden="true"/></strong><span>港美股票、ETF 与港股期权</span></span>
            <span className={`data-connection-state ${connected ? 'online' : !reportOnly && (unknown || view) ? 'offline' : ''}`}>
              <span aria-hidden="true"/>{label}
            </span>
          </summary>
          <div className="data-provider-message">
            <p>{message}</p>
            {usable && !reportOnly && !connected && <p>请登录本机富途 OpenD 以恢复报价。</p>}
          </div>
        </details>
      </li>
    </ul>
    {!hasAccountData ? <p className="data-connection-note">先添加账户数据，再连接行情。</p>
      : unknown ? <p className="data-connection-note" role="status">{error || '连接状态已过期，请刷新重试。'}</p>
      : view && !reportOnly && !usable ? <p className="data-connection-note">启动本机行情采集器，连接后会自动更新。</p> : null}
  </section>;
}
