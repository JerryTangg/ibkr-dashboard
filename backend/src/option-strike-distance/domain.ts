import DecimalJs from 'decimal.js';
import type {Position, Row} from '../accounting';
import type {MarketView} from '../market';
import type {WatchItem} from '../watchlist/types';
import {findInstrument} from '../watchlist/catalog';
import {contractDate} from '../option-earnings/domain';
import type {StrikeDistance, UnderlyingQuote} from './types';

const Decimal = DecimalJs.clone({precision: 80, rounding: DecimalJs.ROUND_HALF_EVEN});
function positive(value: unknown) {
  if (typeof value !== 'string' || value.length > 60 || !/^\d+(\.\d+)?$/.test(value)) return null;
  const n = new Decimal(value);
  return n.isFinite() && n.gt(0) ? n : null;
}
function sameNumber(a: string, b: string) {const x = positive(a), y = positive(b); return !!x && !!y && x.eq(y);}
const nonstandard = (r: Row) => (!!r.subCategory && r.subCategory !== 'P') || /adjust|non.?standard/i.test(r.description || '');
const venueFor = (exchange: string) => ({NASDAQ: 'NASDAQ', NYSE: 'NYSE', AMEX: 'AMEX'}[exchange]);
function contractInfo(p: Position, instruments: Row[], positions: Position[]) {
  if (p.assetCategory !== 'OPT' || !/^[1-9]\d*$/.test(p.underlyingConid || '') || !p.underlyingSymbol ||
    !['P', 'C'].includes(p.putCall) || !positive(p.strike) || !positive(p.multiplier)?.isInteger() || !contractDate(p.expiry))
    throw Error('合约的标的、行权价、方向、乘数或到期资料不完整。');
  if (nonstandard(p)) throw Error('调整合约或非标准交割资料待核对。');
  // Only unadjusted US equity OCC roots can currently be verified. Do not infer
  // a Hong Kong option root, a class alias, an index, or an adjusted deliverable.
  const occ = /^([A-Z]+(?:\.[A-Z]+)?)\s+(\d{6})([CP])(\d{8})$/.exec(p.symbol || '');
  if (p.currency !== 'USD' || !occ || occ[1] !== p.underlyingSymbol ||
    '20' + occ[2] !== p.expiry.replaceAll('-', '') || occ[3] !== p.putCall || !sameNumber(new Decimal(occ[4]).div(1000).toFixed(), p.strike))
    throw Error('暂只能核实标准美股股票期权；该市场、股类代码或调整合约资料待核对。');
  const infos = instruments.filter(r => r.conid === p.conid);
  if (!infos.length) throw Error('缺少同一报表日的合约交割资料。');
  for (const r of infos) {
    if (r.subCategory !== 'P' || r.underlyingCategory !== 'STK' || r.settlementPolicyMethod !== 'Delivery' || nonstandard(r))
      throw Error('标准股票实物交割合约尚未核实。');
    if (['assetCategory', 'symbol', 'currency', 'underlyingConid', 'underlyingSymbol', 'putCall'].some(k => r[k] !== p[k]) ||
      contractDate(r.expiry) !== contractDate(p.expiry) || !sameNumber(r.strike, p.strike) || !sameNumber(r.multiplier, p.multiplier))
      throw Error('合约交割资料与当前持仓不一致。');
  }
  const venues = [...new Set(infos.map(r => r.underlyingListingExchange || '').filter(Boolean))];
  if (venues.length > 1) throw Error('标的上市市场资料冲突。');
  if (venues[0] && !venueFor(venues[0])) throw Error('标的上市市场与当前支持的美股股票期权不一致。');
  if (positions.some(r => r.assetCategory === 'OPT' && r.underlyingConid === p.underlyingConid &&
    (r.underlyingSymbol !== p.underlyingSymbol || r.currency !== p.currency))) throw Error('同一标的证券编号的代码或币种冲突。');
  const stockInfo = instruments.filter(r => r.conid === p.underlyingConid);
  if (stockInfo.some(r => r.assetCategory !== 'STK' || !['COMMON', 'ADR'].includes(r.subCategory) ||
    r.currency !== p.currency || r.symbol !== p.underlyingSymbol || (venues[0] && r.listingExchange && r.listingExchange !== venues[0])))
    throw Error('标的证券类别、股类、上市市场或币种资料冲突。');
  return {venue: venues[0] ? venueFor(venues[0]) : undefined};
}

function binding(p: Position, positions: Position[]) {
  const matches = positions.filter(r => r.conid === p.underlyingConid);
  if (matches.length > 1 || matches.some(r => r.assetCategory !== 'STK' || r.currency !== p.currency ||
    r.symbol !== p.underlyingSymbol || !['COMMON', 'ADR'].includes(r.subCategory)))
    throw Error('正股持仓的证券类别、股类、代码或币种与合约不一致。');
  return matches[0];
}
function instant(value: string | null | undefined, now: number) {
  const at = Date.parse(value || '');
  return Number.isFinite(at) && at <= now + 30000 ? at : null;
}
function holdingQuote(p: Position, stock: Position | undefined, view: MarketView | null, snapshotId: string, now: number, venue: string | undefined): UnderlyingQuote | null {
  // The existing collector derives US.<code> from USD holdings. A conId binds
  // the report position, but cannot by itself prove that provider-code route.
  if (!venue || !stock || !view || view.snapshotId !== snapshotId || !view.collectorConnected || !view.providers.futu.connected) return null;
  const heartbeat = instant(view.collectedAt, now);
  if (heartbeat === null || now - heartbeat >= 45000) return null;
  const matches = view.positions.filter(q => q.conid === stock.conid);
  if (matches.length !== 1) return null;
  const q = matches[0], expectedCode = 'US.' + p.underlyingSymbol;
  if (q.assetCategory !== 'STK' || q.currency !== p.currency || q.symbol !== p.underlyingSymbol ||
    q.provider !== 'futu' || q.sourceCode !== expectedCode || !['live', 'closed', 'frozen', 'delayed'].includes(q.status) ||
    !positive(q.price) || !['last', 'midpoint'].includes(q.method || '') || !['exchange', 'received'].includes(q.timeBasis || '')) return null;
  const at = instant(q.priceAt, now), age = q.market === 'closed' || q.mode === 'frozen' || q.mode === 'delayed_frozen' ? 7 * 86400000 : 300000;
  if (at === null || now - at >= age) return null;
  return {source: 'holding', provider: '富途', instrumentId: stock.conid, sourceCode: expectedCode, currency: q.currency,
    price: q.price!, status: q.status === 'live' ? 'realtime' : q.status as 'closed' | 'frozen' | 'delayed', method: q.method!,
    market: q.market, mode: q.mode, note: q.message, at: q.priceAt, timeBasis: q.timeBasis!, reportDate: null, expiresAt: new Date(Math.min(heartbeat + 45000, at + age)).toISOString()};
}
function watchQuote(p: Position, venue: string | undefined, items: WatchItem[], now: number): UnderlyingQuote | null {
  if (!venue) return null;
  const listing = findInstrument(venue + ':' + p.underlyingSymbol);
  if (!listing || listing.market !== 'US' || listing.currency !== p.currency || listing.code !== p.underlyingSymbol) return null;
  const matches = items.filter(i => i.id === listing.id);
  if (matches.length !== 1) return null;
  const item = matches[0], q = item.quote;
  if (item.venue !== listing.venue || item.market !== listing.market || item.code !== listing.code || item.currency !== p.currency ||
    !['snapshot', 'delayed'].includes(q.status) || !positive(q.last)) return null;
  const at = instant(q.at, now);
  if (at === null || now - at >= 20 * 60000) return null;
  return {source: 'watchlist', provider: '富途', instrumentId: listing.id, sourceCode: 'US.' + listing.code, currency: item.currency,
    price: q.last!, status: q.status as 'snapshot' | 'delayed', market: 'unknown', mode: null, note: '自选来源未提供市场开闭状态，不视为实时行情。', method: 'last', at: q.at, timeBasis: 'exchange', reportDate: null,
    expiresAt: new Date(at + 20 * 60000).toISOString()};
}
function reportQuote(stock: Position | undefined, reportDate: string): UnderlyingQuote | null {
  const day = contractDate(reportDate);
  if (!stock || !positive(stock.markPrice) || !day) return null;
  return {source: 'report', provider: 'IBKR Flex 日报', instrumentId: stock.conid, sourceCode: stock.symbol, currency: stock.currency,
    price: stock.markPrice, status: 'eod', market: null, mode: null, note: null, method: 'report_mark', at: null, timeBasis: 'report_date', reportDate: day, expiresAt: null};
}
const fixed = (value: DecimalJs) => value.gt(0) && value.lt('0.01') ? '小于 0.01' : value.toFixed(2);
const priceText = (value: DecimalJs) => value.toFixed(Math.max(2, value.decimalPlaces()));

export function calculateDistance(p: Position, quote: UnderlyingQuote): StrikeDistance {
  const s = positive(quote.price), k = positive(p.strike);
  if (!s || !k || quote.currency !== p.currency || !['P', 'C'].includes(p.putCall)) throw Error('正股报价、行权价或币种无效。');
  const delta = k.minus(s), amount = delta.abs(), percent = amount.div(s).mul(100), at = delta.isZero();
  return {conid: p.conid, status: 'ready', reason: null, currency: p.currency, underlyingConid: p.underlyingConid,
    underlyingSymbol: p.underlyingSymbol, strike: k.toFixed(), quote, moneyness: at ? 'atm' : (p.putCall === 'P' ? delta.gt(0) : delta.lt(0)) ? 'itm' : 'otm',
    amount: amount.toFixed(), direction: at ? 'at' : delta.gt(0) ? 'up' : 'down', percent: percent.toFixed(),
    display: {underlyingPrice: priceText(s), strike: priceText(k), amount: fixed(amount), percent: fixed(percent)}};
}

export function evaluateStrikeDistance(p: Position, context: {snapshotId: string; reportDate: string; positions: Position[]; instruments: Row[];
  market: MarketView | null; watchlist: WatchItem[]; now: number; metadataIssue?: string; sourceIssues?: string[]}): StrikeDistance {
  const empty: StrikeDistance = {conid: p.conid, status: 'contract_unverified', reason: null, currency: p.currency, underlyingConid: p.underlyingConid,
    underlyingSymbol: p.underlyingSymbol, strike: positive(p.strike)?.toFixed() ?? null, quote: null, moneyness: null, amount: null, direction: null, percent: null, display: null};
  let info: ReturnType<typeof contractInfo>, stock: Position | undefined;
  try {
    if (context.metadataIssue) throw Error(context.metadataIssue);
    info = contractInfo(p, context.instruments, context.positions);
    stock = binding(p, context.positions);
  } catch (error) {return {...empty, reason: (error as Error).message};}
  const live = holdingQuote(p, stock, context.market, context.snapshotId, context.now, info.venue), watch = watchQuote(p, info.venue, context.watchlist, context.now);
  const quote = live || watch || reportQuote(stock, context.reportDate);
  const reasons = [...(context.sourceIssues || [])];
  if (stock && !live) {
    const view = context.market, q = view?.positions.find(r => r.conid === stock!.conid);
    if (!info.venue) reasons.push('缺少可核实的美股上市市场，未复用持仓盘中报价。');
    else if (!view || view.snapshotId !== context.snapshotId) reasons.push('持仓行情尚未取得同一快照的正股报价。');
    else if (!view.collectorConnected || !view.providers.futu.connected || context.now - Date.parse(view.collectedAt || '') >= 45000) reasons.push('正股持仓行情连接中断或采集状态已过期。');
    else if (q?.status === 'stale') reasons.push('正股持仓报价已过期。');
    else reasons.push('正股持仓报价的来源代码、状态或价格未通过核验。');
  }
  if (!stock) reasons.push('当前快照没有该正股持仓。');
  if (!watch && !live) {
    if (!info.venue) reasons.push('缺少可核实的标的上市市场，未复用自选报价。');
    else {
      const candidate = context.watchlist.find(i => i.id === info.venue + ':' + p.underlyingSymbol);
      if (!candidate) reasons.push('已有自选中没有可唯一绑定的上市证券报价。');
      else if (candidate.quote.status === 'stale' || (candidate.quote.at && context.now - Date.parse(candidate.quote.at) >= 1200000)) reasons.push('对应自选报价已过期。');
      else if (candidate.quote.status === 'denied') reasons.push('对应自选报价无行情权限。');
      else reasons.push('对应自选报价的身份、币种、时间或来源状态不可用。');
    }
  }
  if (!quote) return {...empty, status: 'quote_unavailable', reason: '未取得身份与币种一致、状态可用且未过期的正股报价。' +
    reasons.join('')};
  const result = calculateDistance(p, quote);
  if (!live) result.reason = reasons.join('') + (quote.source === 'report' ? '当前使用同一账户快照中的正股日终估价。' : '当前使用已核实上市证券的自选报价。');
  return result;
}
