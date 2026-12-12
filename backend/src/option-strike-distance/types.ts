export type UnderlyingQuote = {
  source: 'holding' | 'watchlist' | 'report';
  provider: '富途' | 'IBKR Flex 日报';
  instrumentId: string;
  sourceCode: string;
  currency: string;
  price: string;
  status: 'realtime' | 'closed' | 'frozen' | 'delayed' | 'snapshot' | 'eod';
  market: 'open' | 'closed' | 'unknown' | null;
  mode: 'realtime' | 'frozen' | 'delayed' | 'delayed_frozen' | 'unknown' | null;
  note: string | null;
  method: 'last' | 'midpoint' | 'report_mark';
  at: string | null;
  timeBasis: 'exchange' | 'received' | 'report_date';
  reportDate: string | null;
  expiresAt: string | null;
};

export type StrikeDistance = {
  conid: string;
  status: 'ready' | 'contract_unverified' | 'quote_unavailable';
  reason: string | null;
  currency: string;
  underlyingConid: string;
  underlyingSymbol: string;
  strike: string | null;
  quote: UnderlyingQuote | null;
  moneyness: 'itm' | 'atm' | 'otm' | null;
  amount: string | null;
  direction: 'up' | 'down' | 'at' | null;
  percent: string | null;
  display: {underlyingPrice: string; strike: string; amount: string; percent: string} | null;
};

export type StrikeDistanceResponse = {snapshotId: string; evaluatedAt: string; items: StrikeDistance[]};
