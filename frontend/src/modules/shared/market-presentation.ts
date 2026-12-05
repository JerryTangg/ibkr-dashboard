import type {MarketView} from '@backend/market';

export function marketAvailability(view: MarketView | null, error: string, now: number) {
  const serverAt = view ? Date.parse(view.serverAt) : NaN;
  const stale = !!view && (!Number.isFinite(serverAt) || now - serverAt > 20000);
  const usable = !!view && !error && !stale && view.collectorConnected;
  const providers = [...new Set(view?.positions.map(p => p.provider) || [])];
  const connected = usable ? providers.filter(p => view?.providers[p].connected).length : 0;
  const state = error || stale ? 'unavailable' : !view ? 'waiting' : connected === 0 ? 'offline' : connected === providers.length ? 'online' : 'partial';
  return {stale, usable, state} as const;
}
