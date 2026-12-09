import {env} from 'cloudflare:workers';
import {digest, equal} from './access-crypto';
import {json} from './security';
import {AccountingError} from './accounting';
import {advanceDailySync, dailySyncStatus} from './daily-sync';

// Sites dispatch must remain owner-private. The additional credential is an
// explicitly enabled, purpose-bound derivative of its existing service bearer;
// it is not claimed to be an independent authentication factor.
export async function handleDailyService(request: Request, operation: string) {
  const expected = env.DAILY_SYNC_SERVICE_TOKEN_HASH, token = request.headers.get('x-fomo-service-token') || '';
  if (env.DAILY_ACCOUNT_SYNC !== '1' || !env.DB || !env.DAILY_SYNC_ORIGIN || new URL(request.url).origin !== env.DAILY_SYNC_ORIGIN ||
      request.headers.has('origin') || request.headers.get('sec-fetch-site') === 'cross-site' || !/^[a-f0-9]{64}$/.test(expected || '') ||
      [env.MARKET_SERVICE_TOKEN_HASH, env.SEED_SERVICE_TOKEN_HASH].includes(expected) || !/^[a-f0-9]{64}$/.test(token) || !equal(await digest(token), expected!)) return json({error: 'DAILY_SERVICE_FORBIDDEN'}, 403);
  const owner = await env.DB.prepare('SELECT owner_id FROM access_config WHERE id=1').first<{owner_id: string}>();
  if (!owner) return json({error: 'DAILY_SERVICE_FORBIDDEN'}, 403);
  try {
    if (operation === 'status' && request.method === 'GET') return json(await dailySyncStatus());
    if (operation !== 'run' || request.method !== 'POST') return json({error: 'NOT_FOUND'}, 404);
    // Only a fixed literal verification flag is accepted. No arbitrary dates,
    // broker credentials, account selection or source objects can be supplied.
    if ([...new URL(request.url).searchParams.keys()].some(key => key !== 'verify') || !['', '1'].includes(new URL(request.url).searchParams.get('verify') || '')) return json({error: 'INVALID_INPUT'}, 400);
    const reader = request.body?.getReader();
    if (reader) while (true) {const part = await reader.read(); if (part.done) break; if (part.value.length) {await reader.cancel(); return json({error: 'INVALID_INPUT'}, 400);}}
    return json(await advanceDailySync('site_owner_service:' + owner.owner_id, new URL(request.url).searchParams.get('verify') === '1'));
  } catch (error) {
    return json({status: 'needs_attention', errorCode: error instanceof AccountingError ? error.code : 'SERVICE_UNAVAILABLE'}, 200);
  }
}
