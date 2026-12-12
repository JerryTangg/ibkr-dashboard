import type {Row} from '../accounting';
import {findInstrument} from '../watchlist/catalog';
import type {ContractEarnings, EarningsSchedule, Release} from './types';

export const issuers = {
  MSFT: {id: 'NASDAQ:MSFT', company: 'Microsoft 微软', directory: 'https://www.microsoft.com/en-us/investor/default'},
  PDD: {id: 'NASDAQ:PDD', company: 'PDD Holdings 拼多多', directory: 'https://investor.pddholdings.com/news-releases'},
  NVDA: {id: 'NASDAQ:NVDA', company: 'NVIDIA 英伟达', directory: 'https://nvidianews.nvidia.com/news?q=financial+results'},
} as const;
export type SupportedTicker = keyof typeof issuers;

export function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}
export function contractDate(value = '') {
  const date = /^\d{8}$/.test(value) ? value.slice(0, 4) + '-' + value.slice(4, 6) + '-' + value.slice(6) : value;
  return validDate(date) ? date : null;
}

// Match the listing, currency, underlying conId and the unadjusted OCC root and
// contract fields. A ticker alone cannot identify an issuer or adjusted option.
export function identifyIssuer(row: Row) {
  const ticker = row.underlyingSymbol;
  if (!Object.hasOwn(issuers, ticker || '')) return null;
  const config = issuers[ticker as SupportedTicker], listing = findInstrument(config.id);
  const occ = /^([A-Z]+)\s+(\d{6})([CP])(\d{8})$/.exec(row.symbol || '');
  if (row.assetCategory !== 'OPT' || row.currency !== 'USD' || !/^[1-9]\d*$/.test(row.underlyingConid || '') ||
    (row.underlyingCategory && row.underlyingCategory !== 'STK') || !listing || listing.currency !== row.currency ||
    !occ || occ[1] !== ticker || '20' + occ[2] !== row.expiry?.replaceAll('-', '') || occ[3] !== row.putCall ||
    Number(occ[4]) / 1000 !== Number(row.strike)) return null;
  return {ticker: ticker as SupportedTicker, ...config};
}

export function localInstant(date: string, time: string, timeZone: string) {
  if (!validDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('INVALID_RELEASE_TIME');
  const desired = Date.parse(date + 'T' + time + ':00Z');
  const formatter = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});
  let candidate = desired;
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(candidate).map(p => [p.type, p.value]));
    const wall = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
    candidate += desired - wall;
  }
  return candidate;
}
function nextDay(date: string) {return new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);}
export function releaseWindow(event: Release): [number, number] {
  if (event.time && !event.approximate) {const at = localInstant(event.date, event.time, event.timeZone); return [at, at];}
  // Session windows are only used for announcements explicitly referring to US
  // markets. An unspecified time never becomes the conference-call time.
  if (['America/New_York', 'America/Los_Angeles'].includes(event.timeZone) && event.session === 'before_open')
    return [localInstant(event.date, '00:00', 'America/New_York'), localInstant(event.date, '09:30', 'America/New_York')];
  if (['America/New_York', 'America/Los_Angeles'].includes(event.timeZone) && event.session === 'after_close')
    return [localInstant(event.date, '16:00', 'America/New_York'), localInstant(nextDay(event.date), '00:00', 'America/New_York')];
  return [localInstant(event.date, '00:00', event.timeZone), localInstant(nextDay(event.date), '00:00', event.timeZone)];
}

export function evaluateContract(row: Row, schedule: EarningsSchedule, now = Date.now()): ContractEarnings {
  const base = {conid: row.conid, schedule};
  if (schedule.status !== 'confirmed') return {...base, status: schedule.status, reason: schedule.reason};
  if (!schedule.event) return {...base, status: 'unavailable', reason: '公告发布时间资料缺失，请重新核对。'};
  const expiry = contractDate(row.expiry);
  if (!expiry) return {...base, status: 'uncertain', reason: '合约到期资料不完整，无法比较财报时间。'};
  const zone = 'America/New_York'; // Only identity-verified US equity options are supported.
  const expiryStart = localInstant(expiry, '00:00', zone), expiryEnd = localInstant(nextDay(expiry), '00:00', zone);
  const [first, last] = releaseWindow(schedule.event);
  if (expiryEnd <= now) return {...base, status: 'elapsed', reason: '合约到期日已过，请核对持仓数据日期。'};
  if (last <= now) return {...base, status: 'pending', reason: '上次公告的发布时间已过，下一次财报日期待确认。'};
  if (first >= expiryEnd) return {...base, status: 'outside_expiry', reason: '已确认的下一次财报在合约到期日之后。'};
  if (last >= expiryStart) return {...base, status: 'uncertain', reason: '财报与合约同日；报表仅提供到期日，缺少准确截止时间，先后待核对。'};
  if (first <= now) return {...base, status: 'uncertain', reason: '已进入公告的发布时段，尚不能确认是否已经发布。'};
  return {...base, status: 'before_expiry', reason: '公司已确认的下一次财报在合约剩余存续期内。'};
}
