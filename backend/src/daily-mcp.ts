import {env} from 'cloudflare:workers';
import {authorize, json} from './security';
import {AccountingError} from './accounting';
import {advanceDailySync, dailySyncStatus} from './daily-sync';

const tools = [
  {name: 'fomo_sync_account_daily', description: '同步最新可用的 IBKR 日终账户报表，独立核验通过后更新私有网站。返回最小任务状态及数据日期；pending 时按 retryAfterSeconds 等待后再次调用。已是最新时不重复请求 IBKR；首次验收可用 verifyConnection=true 核对真实 Flex 联通。同一目标日期的终止或隔离任务不自动重开。没有金额、持仓、凭证或报表下载能力。', inputSchema: {type: 'object', properties: {verifyConnection: {type: 'boolean', default: false}}, additionalProperties: false}},
  {name: 'fomo_daily_sync_status', description: '查看每日账户更新的最小状态及数据日期，不返回账户金额、持仓或凭证。', inputSchema: {type: 'object', properties: {}, additionalProperties: false}},
];
export async function handleDailyMcp(request: Request) {
  if (request.method !== 'POST') return json({error: 'METHOD_NOT_ALLOWED'}, 405, {Allow: 'POST'});
  // This is an explicit cloud-update grant, separate from browser access.
  // Browser origins and existing market/seed machine credentials cannot use it.
  if (request.headers.has('origin') || request.headers.get('sec-fetch-site') === 'cross-site' || request.headers.has('x-fomo-service-token')) return json({error: 'FORBIDDEN'}, 403);
  if (!request.headers.get('content-type')?.startsWith('application/json')) return json({error: 'UNSUPPORTED_MEDIA_TYPE'}, 415);
  const reader = request.body?.getReader(); let raw = '', size = 0; const decoder = new TextDecoder();
  if (!reader) return json({error: 'INVALID_REQUEST'}, 400);
  while (true) {const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > 8192) {await reader.cancel(); return json({error: 'REQUEST_TOO_LARGE'}, 413);} raw += decoder.decode(chunk.value, {stream: true});}
  let message: {jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown>};
  try {message = JSON.parse(raw + decoder.decode());} catch {return json({error: 'INVALID_JSON'}, 400);}
  if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return json({error: 'INVALID_REQUEST'}, 400);
  const reply = (result: unknown) => json({jsonrpc: '2.0', id: message.id ?? null, result});
  const failure = (code: number, text: string) => json({jsonrpc: '2.0', id: message.id ?? null, error: {code, message: text}});
  if (message.method === 'server/discover') return reply({supportedVersions: ['2026-07-28', '2025-11-25'], capabilities: {tools: {}}});
  if (message.method === 'initialize') return reply({protocolVersion: '2026-07-28', capabilities: {tools: {}}, serverInfo: {name: 'fomo-daily-account-sync', version: '1.0.0'}});
  if (message.method === 'notifications/initialized') return new Response(null, {status: 202, headers: {'Cache-Control': 'no-store'}});
  if (message.method === 'ping') return reply({});
  if (message.method === 'tools/list') return reply({tools});
  if (message.method !== 'tools/call') return failure(-32601, 'Method not found');
  const actor = authorize(request);
  if (!actor) return json({error: 'UNAUTHENTICATED'}, 401);
  if (env.DAILY_ACCOUNT_SYNC !== '1' || !env.DB) return json({error: 'DAILY_SYNC_DISABLED'}, 403);
  const owner = await env.DB.prepare('SELECT owner_id FROM access_config WHERE id=1').first<{owner_id: string}>();
  if (!owner || actor !== owner.owner_id) return json({error: 'FORBIDDEN'}, 403);
  const name = message.params?.name, args = message.params?.arguments ?? {};
  if (!tools.some(tool => tool.name === name)) return failure(-32602, 'Unknown tool');
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => name !== 'fomo_sync_account_daily' || key !== 'verifyConnection') || ('verifyConnection' in args && typeof args.verifyConnection !== 'boolean')) return failure(-32602, 'Invalid tool arguments');
  try {
    const state = name === 'fomo_sync_account_daily' ? await advanceDailySync(actor, (args as {verifyConnection?: boolean}).verifyConnection === true) : await dailySyncStatus();
    return reply({content: [{type: 'text', text: JSON.stringify(state)}], isError: ['needs_attention', 'quarantined'].includes(state.status)});
  } catch (error) {
    return reply({content: [{type: 'text', text: JSON.stringify({status: 'needs_attention', errorCode: error instanceof AccountingError ? error.code : 'SERVICE_UNAVAILABLE'})}], isError: true});
  }
}
