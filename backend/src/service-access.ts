import {digest, equal} from './access-crypto';
import {AccessError} from './access';

export async function requireService(request: Request, env: Cloudflare.Env, purpose: 'market' | 'seed') {
  const expected = purpose === 'market' ? env.MARKET_SERVICE_TOKEN_HASH : env.SEED_SERVICE_TOKEN_HASH;
  const other = purpose === 'market' ? env.SEED_SERVICE_TOKEN_HASH : env.MARKET_SERVICE_TOKEN_HASH;
  const token = request.headers.get('x-fomo-service-token') || '';
  if (request.headers.has('origin') || request.headers.get('sec-fetch-site') === 'cross-site' || !expected || !/^[a-f0-9]{64}$/.test(expected) || expected === other || !/^[a-f0-9]{64}$/.test(token) || !equal(await digest(token), expected)) throw new AccessError('SERVICE_FORBIDDEN', 403, '服务凭证无效或未配置');
}
