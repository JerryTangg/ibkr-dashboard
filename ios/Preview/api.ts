import {randomUUID} from 'node:crypto';
import type {IncomingMessage, ServerResponse} from 'node:http';
import type {OptionEarningsResponse} from '../../backend/src/option-earnings/types';
import type {StrikeDistanceResponse} from '../../backend/src/option-strike-distance/types';
import type {PerformancePeriod} from '../../backend/src/performance-comparison';
import type {Interval, ViewLease} from '../../backend/src/stock-kline/types';
import {asOf, cash, configurationKey, detail, openOption, options, overview, performance, positions, snapshotId} from './ledger';
import {catalog, createMarketView, initialWatchIds, intervals, marketBars, marketUpdates, search} from './market';
import {valueMarket} from '../../backend/src/market';
import {previewReport} from './reports';
import {research} from './research';

const views = new Map<string, ViewLease>();
const periods = new Set(['all', '1m', '3m', '6m', '1y']);
const previewCsrf = 'fomo-local-preview';
let watchIds = initialWatchIds;
let revision = 1;

function json(response: ServerResponse, value: unknown, status = 200) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
  response.end(JSON.stringify(value));
}

function failure(response: ServerResponse, status: number, error: string, message: string) {
  json(response, {error, message}, status);
}

function notFound(response: ServerResponse) {
  failure(response, 404, 'PREVIEW_NOT_FOUND', '模拟预览未提供此接口。');
}

function unlocked() {
  const serverTime = Date.now();
  return {unlocked: true, csrf: previewCsrf, serverTime, expiresAt: serverTime + 30 * 60000,
    absoluteExpiresAt: serverTime + 60 * 60000};
}

function watchList() {
  const now = Date.now();
  const evaluatedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + 120000).toISOString();
  return {revision, items: watchIds.map(id => {
    const item = catalog.get(id)!;
    return {...item, quote: {...item.quote, evaluatedAt, expiresAt}};
  })};
}

async function readObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({destroyOnReturn: false})) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 2048) throw Error('BODY_TOO_LARGE');
    chunks.push(bytes);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_INPUT');
  return value as Record<string, unknown>;
}

function earnings(): OptionEarningsResponse {
  const evaluatedAt = new Date().toISOString();
  const reason = '模拟预览未连接公司财报日程。';
  return {snapshotId, evaluatedAt, items: [{conid: openOption.conid, status: 'unsupported', reason,
    schedule: {issuer: 'NVDA', company: 'NVIDIA', status: 'unsupported', event: null, checkedAt: null, attemptedAt: evaluatedAt, reason}}]};
}

function strikeDistance(): StrikeDistanceResponse {
  const evaluatedAt = new Date().toISOString();
  return {snapshotId, evaluatedAt, items: [{conid: openOption.conid, status: 'ready', reason: null,
    currency: 'USD', underlyingConid: openOption.underlyingConid, underlyingSymbol: openOption.underlyingSymbol,
    strike: openOption.strike, moneyness: 'otm', amount: '43.25', direction: 'down', percent: '24.96392496',
    display: {underlyingPrice: '173.25', strike: '130', amount: '43.25', percent: '24.96'},
    quote: {source: 'report', provider: 'IBKR Flex 日报', instrumentId: 'NASDAQ:NVDA', sourceCode: 'NVDA',
      currency: 'USD', price: '173.25', status: 'eod', market: null, mode: null, note: '模拟日终价格',
      method: 'report_mark', at: null, timeBasis: 'report_date', reportDate: asOf, expiresAt: null}}]};
}

export async function servePreviewApi(request: IncomingMessage, response: ServerResponse, pathname: string, query: URLSearchParams) {
  const method = request.method;
  response.setHeader('X-Fomo-Preview', 'synthetic');
  if (method === 'GET' && (pathname === '/api/v1/access/status' || pathname === '/api/v1/access/state')) return json(response, unlocked());
  if (method === 'POST' && pathname === '/api/v1/access/activity') {
    if (request.headers['x-fomo-csrf'] !== previewCsrf) return failure(response, 403, 'INVALID_PREVIEW_CSRF', '模拟会话校验失败。');
    return json(response, unlocked());
  }

  if (method === 'GET' && pathname === '/api/v1/status') {
    return query.get('view') === 'import'
      ? json(response, {activeSnapshotId: snapshotId, asOf, optionsConfiguration: configurationKey, pending: false})
      : json(response, {jobs: [], sources: [], snapshots: []});
  }
  if (method === 'POST' && pathname === '/api/v1/sync/daily') return json(response, {status: 'up_to_date', asOf});
  if (method === 'GET' && pathname === '/api/v1/market') {
    return json(response, valueMarket(snapshotId, {period:[asOf], days:[positions.latest], averageCosts:positions.averageCosts}, null));
  }
  if (method === 'GET' && pathname === '/api/v1/connection') {
    return json(response, {configured:false, jobs:[], encryptionReady:false, queryId:null, tokenMask:null, expiresAt:null});
  }
  if (method === 'GET' && /^\/api\/v1\/(?:reports(?:\/|$)|sources\/)/.test(pathname)) {
    const result = await previewReport(pathname, query);
    if (typeof result==='string') {
      response.writeHead(200, {'Content-Type':'application/xml; charset=utf-8'});
      return response.end(result);
    }
    return result ? json(response, result) : notFound(response);
  }
  if (method === 'POST' && pathname === '/api/v1/reports') {
    return failure(response, 403, 'PREVIEW_READ_ONLY', '模拟预览仅提供已保存的示例，请从历史报表选择。');
  }

  if (method === 'GET' && ['/api/v1/data', '/api/v1/performance', '/api/v1/options/earnings', '/api/v1/options/strike-distance'].includes(pathname)) {
    if (query.get('snapshot') !== snapshotId) return failure(response, 409, 'SNAPSHOT_CHANGED', '请选择当前模拟快照。');
    if (pathname === '/api/v1/data') {
      switch (query.get('view')) {
        case 'overview': return json(response, overview);
        case 'positions': return json(response, positions);
        case 'options':
          if (query.has('configuration') && query.get('configuration') !== configurationKey) {
            return failure(response, 409, 'CONFIGURATION_CHANGED', '模拟配置已更新。');
          }
          return json(response, options);
        case 'cash': return json(response, cash(query));
        case 'detail': {
          const data = detail(query.get('conid') || '');
          return data ? json(response, data) : notFound(response);
        }
        default: return notFound(response);
      }
    }
    if (pathname === '/api/v1/performance') {
      const period = query.get('period') || 'all', returnMethod = query.get('method') || 'twr';
      if (!periods.has(period) || (returnMethod !== 'twr' && returnMethod !== 'mwr')) {
        return failure(response, 400, 'INVALID_PERFORMANCE_RANGE', '请选择支持的收益区间。');
      }
      return json(response, performance(period as PerformancePeriod, returnMethod));
    }
    if (query.get('conids') !== openOption.conid) return notFound(response);
    return json(response, pathname === '/api/v1/options/earnings' ? earnings() : strikeDistance());
  }

  if (method === 'GET' && pathname === '/api/v1/watchlist') return json(response, watchList());
  if (method === 'PATCH' && pathname === '/api/v1/watchlist') {
    const body = await readObject(request);
    if (body.revision !== revision) return failure(response, 409, 'WATCHLIST_CHANGED', '请重新读取模拟自选。');
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length > watchIds.length || new Set(ids).size !== ids.length ||
      !ids.every((id): id is string => typeof id === 'string' && watchIds.includes(id))) {
      return failure(response, 400, 'INVALID_PREVIEW_WATCHLIST', '无效的模拟自选列表。');
    }
    watchIds = ids;
    revision += 1;
    return json(response, watchList());
  }
  if (method === 'GET' && pathname === '/api/v1/watchlist/disclosures') return json(response, {items: []});
  if (method === 'GET' && pathname === '/api/v1/instruments/search') return json(response, search(query.get('q') || ''));
  if (method === 'GET' && pathname === '/api/v1/stock-quote') {
    const item = catalog.get(query.get('listingId') || '');
    return item ? json(response, {instrument: item, quote: item.quote}) : notFound(response);
  }
  const add = /^\/api\/v1\/watchlist\/items\/([^/]+)$/.exec(pathname);
  if (method === 'PUT' && add) {
    const id = add[1];
    if (!catalog.has(id)) return notFound(response);
    if (!watchIds.includes(id)) {
      watchIds = [...watchIds, id];
      revision += 1;
    }
    return json(response, watchList());
  }
  const listing = /^\/api\/v1\/research\/([^/]+)(?:\/(statements|disclosed-indicators|materials|segments|preview-document))?$/.exec(pathname);
  if (method === 'GET' && listing) {
    const item = catalog.get(listing[1]);
    const result = item && research(item, listing[2], query.get('period'));
    if (typeof result==='string') {
      response.writeHead(200, {'Content-Type':'text/plain; charset=utf-8'});
      return response.end(result);
    }
    return result ? json(response, result) : notFound(response);
  }

  if (method === 'POST' && pathname === '/api/v1/stock-kline/views') {
    const {listingId, interval} = await readObject(request);
    const item = typeof listingId === 'string' ? catalog.get(listingId) : undefined;
    if (!item || typeof interval !== 'string' || !intervals.has(interval)) {
      return failure(response, 400, 'INVALID_PREVIEW_CHART', '请选择支持的模拟证券与周期。');
    }
    for (const [id, view] of views) if (view.expiresAt < Date.now()) views.delete(id);
    if (views.size >= 128) return failure(response, 429, 'PREVIEW_VIEW_LIMIT', '请关闭不再使用的模拟图表。');
    const view = createMarketView(item, interval as Interval, randomUUID());
    views.set(view.viewId, view);
    return json(response, view);
  }

  const kline = /^\/api\/v1\/stock-kline\/views\/([a-f0-9-]{36})(?:\/(bars|updates|renew))?$/.exec(pathname);
  if (kline) {
    const [, id, operation] = kline;
    const view = views.get(id);
    if (!view || view.expiresAt < Date.now()) return failure(response, 410, 'PREVIEW_VIEW_EXPIRED', '模拟图表视图已到期。');
    const item = catalog.get(view.instrument.id)!;
    if (operation === 'bars' && method === 'GET') return json(response, marketBars(view, item));
    if (operation === 'updates' && method === 'GET') return json(response, marketUpdates(view, item));
    if (operation === 'renew' && method === 'POST') {
      const renewed = createMarketView(item, view.interval, view.viewId);
      views.set(id, renewed);
      return json(response, renewed);
    }
    if (!operation && method === 'DELETE') {
      views.delete(id);
      return json(response, {released: true});
    }
  }
  return notFound(response);
}
