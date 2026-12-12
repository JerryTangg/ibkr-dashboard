import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {deferredModule} from './modules/shared/lazy-module';
import type {Tab} from './modules/shared/ui';
import {AccessGate} from './modules/access/gate';
import './styles.css';
import './fomo.css';
import './modules/shared/controls.css';
const Dashboard=deferredModule(()=>import('./dashboard'),'投资看板');
import './modules/iphone/iphone.css';
import {phoneBridge} from './modules/iphone/navigation';
function readRoute() {
  const path = window.location.pathname.replace(/^\/|\/$/g, '');
  if (path === 'cash') window.history.replaceState({}, '', '/cash/transactions' + window.location.search);
  const tab: Tab = path === 'cash' || path === 'cash/transactions' ? 'cash-transactions'
    : path === 'more' && phoneBridge(window) ? 'more'
    : /^watchlist\/[^/]+\/research$/.test(path) ? 'watchlist'
    : ['watchlist', 'positions', 'options', 'reports', 'data'].includes(path) ? path as Tab : 'overview';
  const researchPath=/^watchlist\/([^/]+)\/research$/.exec(path);
  let researchId:string|undefined;
  try {researchId=researchPath ? decodeURIComponent(researchPath[1]) : undefined;} catch {researchId=researchPath?.[1];}
  const from = new URLSearchParams(window.location.search).get('from');
  const cashOrigin = from === 'overview' ? 'overview' as const : from === 'more' && phoneBridge(window) ? 'more' as const : 'positions' as const;
  return {tab, section: window.location.hash.slice(1), cashOrigin, researchId, search: window.location.search};
}
function App() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {window.removeEventListener('popstate', update); window.removeEventListener('hashchange', update);};
  }, []);
  return <AccessGate><Dashboard displayName="我的账户" initialTab={route.tab} section={route.section} cashOrigin={route.cashOrigin} researchId={route.researchId} search={route.search}/></AccessGate>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
