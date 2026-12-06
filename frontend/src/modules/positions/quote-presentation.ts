import Decimal from 'decimal.js';
import type {Position} from '@backend/accounting';
import type {LivePosition, MarketView} from '@backend/market';
import {marketAvailability} from '../shared/market-presentation';
import {beijingTime} from '../shared/time';
import {date} from '../shared/ui';

const labels: Record<LivePosition['status'], string> = {
  live: '实时', closed: '休市', frozen: '冻结', delayed: '延迟', stale: '已过期',
  missing: '暂无报价', disconnected: '未连接', unknown: '待确认',
};

function validPrice(value: string | null | undefined, allowZero = false) {
  if (!value) return false;
  try {
    const amount = new Decimal(value);
    return amount.isFinite() && (allowZero ? amount.gte(0) : amount.gt(0));
  } catch {return false;}
}

export function holdingQuote(position: Position, snapshotId: string, reportDate: string, market: {view: MarketView | null; error: string; now: number}) {
  const {view, error, now} = market;
  // The mark and its date belong to the same published account snapshot.
  const unavailable = (label: string, title = label) => {
    if (/^\d{8}$/.test(reportDate) && validPrice(position.markPrice, true)) {
      const asOf = date(reportDate);
      return {value: position.markPrice, label: '日终估价', asOf, title: `IBKR Flex 日报 · ${asOf}`, live: false};
    }
    return {value: null, label, asOf: null, title, live: false};
  };
  if (!view) return unavailable(error ? '暂不可用' : '等待报价');
  if (view.snapshotId !== snapshotId) return unavailable('待更新', '持仓快照与行情不一致');
  const {usable, stale} = marketAvailability(view, error, now);
  if (!usable) return unavailable(error || stale ? '暂不可用' : '未连接', error || (stale ? '行情状态已过期' : '行情未连接'));
  const quote = view.positions.find(item => item.conid === position.conid && item.currency === position.currency);
  if (quote?.provider !== 'futu') return unavailable('暂无报价');
  if (!view.providers.futu.connected) return unavailable('未连接');
  if (!['live', 'closed', 'frozen', 'delayed'].includes(quote.status)) return unavailable(labels[quote.status], quote.message || labels[quote.status]);
  const at = Date.parse(quote.priceAt || '');
  const maxAge = quote.market === 'closed' || quote.mode === 'frozen' || quote.mode === 'delayed_frozen' ? 7 * 86400000 : 300000;
  if (!Number.isFinite(at) || at > now + 30000 || now - at > maxAge) return unavailable('已过期');
  if (!validPrice(quote.price)) return unavailable('暂无报价');
  const method = quote.method === 'midpoint' ? '买卖中间价' : quote.method === 'last' ? '最近成交价' : '';
  if (!method) return unavailable('待确认');
  const time = beijingTime(quote.priceAt);
  return {
    value: quote.price,
    label: '富途 · ' + labels[quote.status] + (quote.method === 'midpoint' ? ' · 中间价' : ''),
    asOf: time.slice(0, -3),
    title: `富途${method} · ${time} 北京时间${quote.timeBasis === 'received' ? '（接收时间）' : ''}${quote.message ? ' · ' + quote.message : ''}`,
    live: quote.status === 'live',
  };
}
