import type {Bar, BarsResponse, Interval, SourceStatus, UpdatesResponse, ViewLease} from '../../backend/src/stock-kline/types';
import type {Instrument, WatchItem, WatchQuote} from '../../backend/src/watchlist/types';

const MINUTE = 60000;
const DAY = 1440 * MINUTE;
const lastClose = Date.UTC(2026, 11, 11, 21);

function instrument(venue: string, code: string, name: string, market: Instrument['market'], currency: string): Instrument {
  return {id: venue + ':' + code, venue, code, name, market, currency};
}

function quote(stock: Instrument, last: string, previous: string, volume: string): WatchQuote {
  const at = stock.market === 'US' ? '2026-12-11T21:00:00.000Z' : '2026-12-11T08:00:00.000Z';
  const change = Number(last) - Number(previous);
  return {last, previous, change: change.toFixed(2), percent: (change / Number(previous) * 100).toFixed(2),
    volume, turnover: (Number(last) * Number(volume)).toFixed(2), at, status: 'snapshot', sourceLabel: '模拟行情',
    sourceAt: at, timeBasis: 'historical', timezone: stock.market === 'US' ? 'America/New_York' : 'Asia/Hong_Kong',
    tradingDate: '2026-12-11', marketPhase: 'closed', quality: 'unverified', priceKind: 'close'};
}

function listing(venue: string, code: string, name: string, market: Instrument['market'], currency: string,
  last: string, previous: string, volume: string): WatchItem {
  const stock = instrument(venue, code, name, market, currency);
  return {...stock, quote: quote(stock, last, previous, volume)};
}

const items = [
  listing('NASDAQ', 'AAPL', 'Apple', 'US', 'USD', '247.50', '243.07', '42935000'),
  listing('NASDAQ', 'MSFT', 'Microsoft', 'US', 'USD', '482.50', '483.65', '23412000'),
  listing('NASDAQ', 'NVDA', 'NVIDIA', 'US', 'USD', '173.25', '168.89', '183540000'),
  listing('HK', '00700', 'Tencent', 'HK', 'HKD', '412.80', '408.60', '20185000'),
  listing('NASDAQ', 'TSLA', 'Tesla', 'US', 'USD', '411.20', '418.67', '59723000'),
  listing('NASDAQ', 'AMZN', 'Amazon', 'US', 'USD', '218.64', '216.10', '30219000'),
  listing('SH', '600519', '贵州茅台', 'CN', 'CNY', '1478.15', '1468.80', '2286000'),
  listing('SZ', '002594', '比亚迪', 'CN', 'CNY', '101.23', '103.30', '13673000'),
];

export const catalog = new Map(items.map(item => [item.id, item]));
export const initialWatchIds = items.slice(0, 7).map(item => item.id);
export const intervals: ReadonlySet<string> = new Set(['1m', '5m', '15m', '60m', 'day', 'week', 'month']);

export function identity({id, venue, code, name, market, currency}: Instrument): Instrument {
  return {id, venue, code, name, market, currency};
}

export function search(query: string) {
  const normalized = query.trim().toUpperCase();
  if (!normalized) return [];
  return items.filter(item => item.id.includes(normalized) || item.name.toUpperCase().includes(normalized) ||
    (item.market === 'HK' && /^\d+$/.test(normalized) && item.code === normalized.padStart(5, '0'))).map(identity);
}

export function createMarketView(item: WatchItem, interval: Interval, viewId: string): ViewLease {
  const serverTime = Date.now();
  return {viewId, seriesId: 'preview:' + item.id + ':' + interval, expiresAt: serverTime + 60000,
    instrument: identity(item), interval, serverTime};
}

type Slot = {date: string; from: number; until: number};

function iso(timestamp: number) {
  return new Date(timestamp).toISOString();
}

function timeSlots(stock: Instrument, interval: Interval): Slot[] {
  const us = stock.market === 'US';
  const sessions = us ? [[870, 1260]] : stock.market === 'HK' ? [[90, 240], [300, 480]] : [[90, 210], [300, 420]];
  const end = Date.UTC(2026, 11, 11);
  if (interval === 'week' || interval === 'month') {
    const count = interval === 'week' ? 30 : 24;
    return Array.from({length: count}, (_, index) => {
      const offset = index - count + 1;
      const from = interval === 'week' ? end - (4 - offset * 7) * DAY : Date.UTC(2026, 11 + offset, 1);
      const until = interval === 'week' ? from + 7 * DAY : Date.UTC(2026, 12 + offset, 1);
      return {date: iso(from).slice(0, 10), from, until};
    });
  }
  const count = interval === 'day' ? 122 : interval === '1m' ? 2 : interval === '60m' ? 14 : 8;
  const days: number[] = [];
  for (let at = end; days.length < count; at -= DAY) {
    const weekday = new Date(at).getUTCDay();
    if (weekday > 0 && weekday < 6) days.unshift(at);
  }
  if (interval === 'day') return days.map(from => ({date: iso(from).slice(0, 10), from, until: from + DAY}));
  const size = Number(interval.slice(0, -1)) * MINUTE;
  return days.flatMap(day => sessions.flatMap(([start, close]) => {
    const from = day + start * MINUTE, until = day + close * MINUTE;
    return Array.from({length: Math.ceil((until - from) / size)}, (_, index) => ({
      date: iso(day).slice(0, 10), from: from + index * size, until: Math.min(from + (index + 1) * size, until),
    }));
  }));
}

const klineStatus: SourceStatus = {connection: 'connected', permission: 'unknown', delaySeconds: null,
  marketPhase: 'closed', reason: '模拟历史行情', historyAvailable: true, liveAvailable: false, comparable: true};

function candles(item: WatchItem, interval: Interval): Bar[] {
  const last = Number(item.quote.last);
  const minute = interval.endsWith('m');
  const slots = timeSlots(item, interval);
  const prices = slots.map((_, index) => {
    const progress = (index + 1) / slots.length;
    const amplitude = minute ? .013 : .097;
    const noise = (Math.sin(index * .55) * .23 + Math.sin(index * 1.31) * .13 + Math.cos(index * .18) * .32) * (1 - progress ** 7);
    return last * (1 - amplitude * (1 - progress + noise));
  });
  return slots.map(({date, from, until}, index) => {
    const open = prices[index - 1] ?? prices[index] * .998;
    const close = prices[index];
    const wick = last * (minute ? .0006 : .0045) * (.6 + Math.abs(Math.sin(index * .9)));
    return {
      barKey: minute ? iso(from) : date, tradingDate: date, periodStart: iso(from), periodEnd: iso(until),
      sourceTimeKey: iso(from), open: open.toFixed(2), close: close.toFixed(2), high: (Math.max(open, close) + wick).toFixed(2),
      low: (Math.min(open, close) - wick).toFixed(2),
      volumeShares: Math.round((.5 + Math.abs(Math.cos(index * .7))) * (minute ? 64000 : 7000000)).toString(),
      state: 'confirmed', receivedAt: item.quote.at ?? iso(lastClose),
    };
  });
}

function quoteFields(item: WatchItem) {
  return {last: item.quote.last!, previousSessionClose: item.quote.previous, change: item.quote.change,
    changePct: item.quote.percent, currency: item.currency, quoteAt: item.quote.at,
    receivedAt: item.quote.at ?? iso(lastClose), timeBasis: 'source' as const};
}

export function marketBars(view: ViewLease, item: WatchItem): BarsResponse {
  const bars = candles(item, view.interval);
  return {instrument: view.instrument, interval: view.interval, seriesId: view.seriesId, generation: 1, cursor: 1, bars,
    quote: quoteFields(item), status: klineStatus, gaps: [], missingSlots: [], serverTime: Date.now(),
    nextBefore: null, historyRequest: null, exhausted: true, lastReceivedAt: item.quote.at,
    coverage: {from: bars[0].barKey, through: bars.at(-1)!.barKey}, retryAfterMs: 10000,
    calendarSlots: view.interval.endsWith('m') ? bars.map(bar => bar.periodStart) : []};
}

export function marketUpdates(view: ViewLease, item: WatchItem): UpdatesResponse {
  const bars = marketBars(view, item);
  return {fromCursor: 1, toCursor: 1, generation: 1, reset: false,
    quote: bars.quote, status: bars.status, changedBars: [], gaps: [], missingSlots: [], calendarSlots: bars.calendarSlots,
    serverTime: bars.serverTime, lastReceivedAt: bars.lastReceivedAt, nextPollMs: bars.retryAfterMs};
}
