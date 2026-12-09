export type StockMarket = 'HK' | 'US' | 'CN';
export type Instrument = {
  id: string;
  venue: string;
  market: StockMarket;
  code: string;
  name: string;
  currency: string;
};
export type WatchQuote = {
  last: string | null;
  previous: string | null;
  change: string | null;
  percent: string | null;
  volume: string | null;
  turnover: string | null;
  at: string | null;
  status: 'snapshot' | 'stale' | 'pending' | 'unavailable' | 'denied' | 'delayed';
};
export type WatchItem = Instrument & {quote: WatchQuote};
export type WatchList = {revision: number; items: WatchItem[]};
