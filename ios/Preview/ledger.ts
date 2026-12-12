import type {Day, Position, Row} from '../../backend/src/accounting';
import type {CashData, DetailData, OptionsData, OverviewData, PositionsData} from '../../backend/src/ledger-view-types';
import type {ComparisonPoint, ComparisonSummary, PerformancePeriod} from '../../backend/src/performance-comparison';
import type {ReturnMethod} from '../../backend/src/performance';

export const asOf = '20261211';
export const snapshotId = 'de000000-0000-4000-8000-000000000001';
export const configurationKey = 'ios-preview';
const header = {snapshotId, asOf};

function stock(conid: string, symbol: string, description: string, currency: string, quantity: string,
  markPrice: string, cost: string, value: string, unrealized: string, baseValue = value): Position {
  return {conid, symbol, description, assetCategory: 'STK', currency, quantity, multiplier: '1',
    markPrice, cost, value, unrealized, baseValue};
}

const apple = stock('265598', 'AAPL', 'Apple', 'USD', '133', '247.50', '25835.25', '32917.50', '7082.25');
const microsoft = stock('272093', 'MSFT', 'Microsoft', 'USD', '68', '482.50', '31450.00', '32810.00', '1360.00');
const nvidia = stock('4815747', 'NVDA', 'NVIDIA', 'USD', '142', '173.25', '26802.50', '24601.50', '-2201.00');
const tencent = stock('152916', '700', 'Tencent', 'HKD', '400', '412.80', '147680.00', '165120.00', '17440.00', '21135.36');

export const openOption: Position = {
  conid: '990000001', symbol: 'NVDA  270115P00130000', description: 'NVIDIA Jan 2027 130 Put',
  assetCategory: 'OPT', currency: 'USD', quantity: '-1', multiplier: '100', markPrice: '1.35',
  cost: '-240.00', value: '-135.00', unrealized: '105.00', baseValue: '-135.00',
  underlyingConid: nvidia.conid, underlyingSymbol: nvidia.symbol, putCall: 'P', strike: '130', expiry: '20270115',
};
const openContract: Row = {...openOption, endingQuantity: '-1', netPremiumCash: '240', realized: '0', transferredToStock: '0'};
const closedContract: Row = {
  conid: '990000002', symbol: 'AAPL  261120C00270000', description: 'Apple Nov 2026 270 Call',
  assetCategory: 'OPT', currency: 'USD', multiplier: '100', underlyingConid: apple.conid, underlyingSymbol: apple.symbol,
  putCall: 'C', strike: '270', expiry: '20261120', endingQuantity: '0', netPremiumCash: '185', realized: '185', transferredToStock: '0',
};

const latest: Day = {
  date: asOf, nav: '128640.50', brokerNav: '128640.50', cashBase: '17291.14', positionsBase: '111329.36',
  stockBase: '111464.36', optionsBase: '-135.00', accrual: '20.00', dividendAccrual: '0', interestAccrual: '20.00',
  netFlow: '0', cumulativeTwr: '16.94590909', dailyTwr: '0.25576655', rates: {USD: '1', HKD: '0.128'},
  positions: [apple, microsoft, nvidia, tencent, openOption],
  cash: [{currency: 'USD', balance: '14731.14', settled: '14731.14', unsettled: '0'},
    {currency: 'HKD', balance: '20000.00', settled: '20000.00', unsettled: '0'}],
};

const averageCosts: PositionsData['averageCosts'] = {
  asOf,
  byConid: {
    [apple.conid]: {unitPrice: '194.25', costBasis: apple.cost, unrealized: apple.unrealized, returnPercent: '27.4131', baseUnrealized: apple.unrealized, issue: null},
    [microsoft.conid]: {unitPrice: '462.50', costBasis: microsoft.cost, unrealized: microsoft.unrealized, returnPercent: '4.3243', baseUnrealized: microsoft.unrealized, issue: null},
    [nvidia.conid]: {unitPrice: '188.75', costBasis: nvidia.cost, unrealized: nvidia.unrealized, returnPercent: '-8.2119', baseUnrealized: nvidia.unrealized, issue: null},
    [tencent.conid]: {unitPrice: '369.20', costBasis: tencent.cost, unrealized: tencent.unrealized, returnPercent: '11.8093', baseUnrealized: '2232.32', issue: null},
    [openOption.conid]: {unitPrice: '2.40', costBasis: openOption.cost, unrealized: openOption.unrealized, returnPercent: '43.75', baseUnrealized: openOption.unrealized, issue: null},
  },
  totalUnrealizedBase: '8578.57',
  issue: null,
};

function dayKey(timestamp: number) {
  return new Date(timestamp).toISOString().slice(0, 10).replaceAll('-', '');
}

const DAY = 86400000;
const openingNav = 110000;
const closingNav = Number(latest.nav);
const valuationDates = Array.from({length: 166}, (_, index) => Date.UTC(2026, 5, 29) + index * DAY)
  .filter(timestamp => {
    const day = new Date(timestamp).getUTCDay();
    return day !== 0 && day !== 6;
  });
const anchors = [110480, 112240, 110980, 115230, 113670, 117360, 115850, 120980, 118760, 121420, 120310, 124620, 122770, 127480, 125530, closingNav];

// Deterministic display data for a fictitious account without external cash flows.
const history = valuationDates.map((timestamp, index, dates) => {
  const progress = index / (dates.length - 1);
  const position = progress * (anchors.length - 1);
  const segment = Math.min(Math.floor(position), anchors.length - 2);
  const fraction = position - segment;
  const movement = (Math.sin(index * 1.65) * 475 + Math.sin(index * .71) * 235) * Math.sin(fraction * Math.PI);
  const nav = index === dates.length - 1 ? latest.nav
    : (anchors[segment] + (anchors[segment + 1] - anchors[segment]) * fraction + movement).toFixed(2);
  return {date: dayKey(timestamp), nav};
});

export const positions: PositionsData = {...header, latest, averageCosts};
export const overview: OverviewData = {
  ...positions,
  allocation: {
    date: asOf, currency: 'USD', securityCount: 5, mode: 'signed',
    issue: '含期权空头，以账户净资产为基数展示带符号占比。',
    items: [
      ...latest.positions.map(position => ({id: position.conid, label: position === tencent ? '00700' : position === openOption ? 'NVDA Put' : position.symbol,
        kind: 'security' as const, value: position.baseValue, weight: (Number(position.baseValue) / closingNav * 100).toFixed(4)})),
      {id: 'cash-USD', label: '现金 · USD', kind: 'cash', value: '14731.14', weight: '11.4514'},
      {id: 'cash-HKD', label: '现金 · HKD', kind: 'cash', value: '2560.00', weight: '1.9900'},
      {id: 'accrual', label: '应计款项', kind: 'accrual', value: '20.00', weight: '0.0155'},
    ],
  },
  performance: {
    periodProfit: '18640.50',
    points: history.map(({date, nav}) => ({date, mwr: ((Number(nav) / openingNav - 1) * 100).toFixed(8), issue: null})),
  },
};

export const options: OptionsData = {
  ...positions, configurationKey, options: [openContract, closedContract],
  events: [{conid: closedContract.conid, date: closedContract.expiry, transactionType: 'Expiration'}],
  optionsSummary: {
    asOf, currency: 'USD',
    cash: {
      amount: '17291.14', settled: '17291.14', pendingDebits: '0', accruedDebits: '0', equivalents: [],
      putReserve: '13000.00', reserveRows: [{conid: openOption.conid, expiry: openOption.expiry, nativeAmount: '13000', usdAmount: '13000', issue: null}],
      currencyComparison: {rows: [{currency: 'USD', settled: '14731.14', putReserve: '13000', difference: '1731.14', issue: null}], issue: null},
      remaining: '4291.14', issue: null,
    },
    unrealized: {amount: '105', currencies: [{currency: 'USD', amount: '105'}], issue: null},
    realized: {amount: '185', currencies: [{currency: 'USD', amount: '185'}], issue: null},
  },
};

function syntheticTrade(row: Row, tradeID: string, reportDate: string, settleDateTarget: string, quantity: string, tradePrice: string, netCash: string): Row {
  return {conid: row.conid, symbol: row.symbol, currency: row.currency, assetCategory: row.assetCategory,
    tradeID, reportDate, tradeDate: reportDate, settleDateTarget, quantity, tradePrice, netCash,
    buySell: quantity.startsWith('-') ? 'SELL' : 'BUY', ibCommission: '0', transactionType: 'ExchTrade'};
}
export const trades = [
  syntheticTrade(apple, 'DEMO-1001', '20260702', '20260706', '133', '194.25', '-25835.25'),
  syntheticTrade(microsoft, 'DEMO-1002', '20260708', '20260709', '68', '462.50', '-31450.00'),
  syntheticTrade(nvidia, 'DEMO-1003', '20260810', '20260811', '142', '188.75', '-26802.50'),
  syntheticTrade(tencent, 'DEMO-1004', '20260903', '20260907', '400', '369.20', '-147680.00'),
  syntheticTrade(openOption, 'DEMO-1005', '20261202', '20261203', '-1', '2.40', '240.00'),
  syntheticTrade(closedContract, 'DEMO-1006', '20261027', '20261028', '-1', '1.85', '185.00'),
];

export function detail(conid: string): DetailData | null {
  const found = latest.positions.filter(position => position.conid === conid);
  const option = options.options.find(contract => contract.conid === conid) ?? null;
  if (!found.length && !option) return null;
  return {...positions, latest: {...latest, positions: found}, option, trades: trades.filter(trade => trade.conid === conid), assignments: []};
}

export function cash(query: URLSearchParams): CashData {
  const type = 'Security trade';
  const rows = trades.map(trade => ({date: trade.reportDate, settleDate:trade.settleDateTarget, currency: trade.currency, type,
    amount: trade.netCash, symbol: trade.symbol, transactionID: trade.tradeID})).sort((a,b) => b.date.localeCompare(a.date));
  const filtered = rows.filter(row => (!query.has('currency') || row.currency === query.get('currency')) &&
    (!query.has('type') || row.type === query.get('type')));
  return {...header, latest, rows: filtered, total: filtered.length, page: 1, currencies: ['USD', 'HKD'], types: [type]};
}

export function performance(period: PerformancePeriod, method: ReturnMethod): ComparisonSummary {
  const months = {all: 0, '1m': 1, '3m': 3, '6m': 6, '1y': 12}[period];
  const requestedStart = period === 'all' ? history[0].date : dayKey(Date.UTC(2026, 11 - months, 11));
  const firstIndex = history.findIndex(point => point.date >= requestedStart);
  const base = firstIndex === 0 ? openingNav : Number(history[firstIndex - 1].nav);
  const openingDate = firstIndex === 0 ? dayKey(valuationDates[0] - DAY) : history[firstIndex - 1].date;
  const navPoints = history.slice(firstIndex);
  const start = navPoints[0].date;
  const hasBenchmarks = method === 'twr';
  const toBenchmark = (available: boolean) => ({available, issue: null, version: available ? 'ios-preview' : null,
    collectedAt: null, openingValuation: available ? openingDate : null, closingValuation: available ? asOf : null});
  const points: ComparisonPoint[] = [
    {date: openingDate, nav: base.toFixed(2), kind: 'opening', account: '0', issue: null,
      SPY: hasBenchmarks ? '0' : null, QQQ: hasBenchmarks ? '0' : null,
      excessSPY: hasBenchmarks ? '0' : null, excessQQQ: hasBenchmarks ? '0' : null,
      SPYDate: hasBenchmarks ? openingDate : null, QQQDate: hasBenchmarks ? openingDate : null},
    ...navPoints.map(({date, nav}, index): ComparisonPoint => {
      const account = (Number(nav) / base - 1) * 100;
      const progress = (index + 1) / navPoints.length;
      const spy = account * .46 + Math.sin(progress * 12) * progress * 1.1;
      const qqq = account * .68 + Math.sin(progress * 14) * progress * 1.4;
      return {date, nav, kind: 'valuation', account: account.toFixed(8), issue: null,
        SPY: hasBenchmarks ? spy.toFixed(4) : null, QQQ: hasBenchmarks ? qqq.toFixed(4) : null,
        excessSPY: hasBenchmarks ? (account - spy).toFixed(4) : null, excessQQQ: hasBenchmarks ? (account - qqq).toFixed(4) : null,
        SPYDate: hasBenchmarks ? date : null, QQQDate: hasBenchmarks ? date : null};
    }),
  ];
  return {snapshotId, period, method, currency: 'USD', requestedStart, requestedEnd: asOf, openingDate, start, end: asOf,
    reportRanges: {return: {from: start, to: asOf}, nav: {from: start, to: asOf}}, points, navPoints, notes: [], issue: null,
    benchmarks: {SPY: toBenchmark(hasBenchmarks), QQQ: toBenchmark(hasBenchmarks)}};
}
