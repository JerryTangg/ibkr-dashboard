import type {MarketView} from '@backend/market';

export function marketAvailability(view: MarketView | null, error: string, now: number) {
  const serverAt = view ? Date.parse(view.serverAt) : NaN;
  const stale = !!view && (!Number.isFinite(serverAt) || now - serverAt > 20000);
  const usable = !!view && !error && !stale && view.collectorConnected;
  const state = error || stale ? 'unavailable' : !view ? 'waiting' : usable && view.providers.futu.connected ? 'online' : 'offline';
  return {stale, usable, state} as const;
}
