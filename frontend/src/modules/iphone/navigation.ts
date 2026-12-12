import type {Tab} from '../shared/ui';

// This capability selects presentation only. AccessGate and the HTTP session
// remain the sole authority for mounting and using the private dashboard.
const routes = {overview:'/', positions:'/positions', watchlist:'/watchlist', options:'/options', more:'/more'} as const;
export type PhoneTab = keyof typeof routes;
type Bridge = {postMessage: (value:PhoneTab|'hidden')=>void};
type PhoneWindow = Pick<Window,'navigator'> & {webkit?:{messageHandlers?:{fomoNavigation?:Bridge}}};

export function phoneBridge(host:PhoneWindow):Bridge | undefined {
  if (!/(?:^|\s)FomoIOS\/1(?:\s|$)/.test(host.navigator.userAgent)) return;
  const bridge = host.webkit?.messageHandlers?.fomoNavigation;
  return typeof bridge?.postMessage === 'function' ? bridge : undefined;
}

export function phoneRoute(value:unknown) {
  return typeof value === 'string' && Object.hasOwn(routes,value) ? routes[value as PhoneTab] : null;
}

export function phoneSelection(tab:Tab, origin:'overview'|'positions'|'more'):PhoneTab {
  if (tab === 'cash-transactions') return origin;
  return tab === 'reports' || tab === 'data' ? 'more' : tab;
}
