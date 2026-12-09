import rows from './directory.json';
import type {Instrument, StockMarket} from './types';

// Chinese trading names complement the English US listing files.
const usNames: Record<string, string> = {
  AAPL: '苹果', NVDA: '英伟达', TSLA: '特斯拉', MSFT: '微软', AMZN: '亚马逊',
  GOOGL: '谷歌 A', GOOG: '谷歌 C', META: 'Meta 平台', NFLX: '奈飞', TSM: '台积电',
  V: 'Visa 维萨', ASML: '阿斯麦', SONY: '索尼', HSBC: '汇丰控股',
  AMD: '超威半导体', INTC: '英特尔', AVGO: '博通', DIS: '迪士尼', KO: '可口可乐',
  JPM: '摩根大通', 'BRK.B': '伯克希尔 B', 'BRK.A': '伯克希尔 A',
  BABA: '阿里巴巴', JD: '京东', BIDU: '百度', PDD: '拼多多', NIO: '蔚来',
  LI: '理想汽车', XPEV: '小鹏汽车', BILI: '哔哩哔哩', NTES: '网易', TME: '腾讯音乐',
};
const fold = (s: string) => s.normalize('NFKC').toUpperCase().replace(/[.\-\s]/g, '');
type Indexed = {stock: Instrument; ticker: string; name: string; aliases: string};
let cached: {byId: Map<string, Instrument>; index: Indexed[]} | undefined;
function catalog() {
  if (cached) return cached;
  const byId = new Map<string, Instrument>(), index: Indexed[] = [];
  for (const [venue, code, listedName, currency, aliases] of rows) {
    const market: StockMarket = venue === 'HK' ? 'HK' : ['SH', 'SZ', 'BJ'].includes(venue) ? 'CN' : 'US';
    const stock = {id: venue + ':' + code, venue, market, code, currency,
      name: (market === 'US' && usNames[code]) || listedName};
    byId.set(stock.id, stock);
    index.push({stock, ticker: fold(code), name: fold(stock.name), aliases: fold(aliases + ' ' + listedName)});
  }
  return cached = {byId, index};
}
export function findInstrument(id: string) { return catalog().byId.get(id); }

export function searchInstruments(input: string): Instrument[] {
  const text = input.normalize('NFKC').trim().toUpperCase();
  if (!text || text.length > 80) return [];
  const prefix = /^(HK|US|SH|SZ|BJ|CN|NASDAQ|NYSE)[:.](.+)$/.exec(text);
  const suffix = /^(.+)\.(HK|US|SS|SH|SZ|BJ)$/.exec(text);
  const venue = prefix?.[1] || (suffix?.[2] === 'SS' ? 'SH' : suffix?.[2]);
  const q = fold(prefix?.[2] || suffix?.[1] || text);
  if (!q) return [];
  const hits: {score: number; stock: Instrument}[] = [];
  for (const {stock, ticker, name, aliases} of catalog().index) {
    if (venue && venue !== stock.venue && venue !== stock.market) continue;
    let score: number;
    if (ticker === q || (stock.market === 'HK' && /^\d{1,5}$/.test(q) && q.padStart(5,'0') === ticker)) score = 0;
    else if (name === q) score = 1;
    else if (name.startsWith(q) || ticker.startsWith(q)) score = 2;
    else if (name.includes(q) || aliases.includes(q)) score = 3;
    else continue;
    hits.push({stock, score});
  }
  return hits.sort((a,b) => a.score - b.score || a.stock.code.localeCompare(b.stock.code))
    .slice(0,30).map(hit => hit.stock);
}
