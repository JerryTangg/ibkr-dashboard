import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import Dashboard from './dashboard';
import type {Tab} from './modules/shared/ui';
import {AccessGate} from './modules/access/gate';
import './styles.css';
import './fomo.css';
import './modules/shared/controls.css';
function readRoute() {
  const path = window.location.pathname.replace(/^\/|\/$/g, '');
  if (path === 'cash') window.history.replaceState({}, '', '/cash/transactions' + window.location.search);
  const tab: Tab = path === 'cash' || path === 'cash/transactions' ? 'cash-transactions'
    : ['positions', 'options', 'data'].includes(path) ? path as Tab : 'overview';
  const cashOrigin = new URLSearchParams(window.location.search).get('from') === 'overview' ? 'overview' as const : 'positions' as const;
  return {tab, section: window.location.hash.slice(1), cashOrigin};
}
function App() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => {window.removeEventListener('popstate', update); window.removeEventListener('hashchange', update);};
  }, []);
  return <AccessGate><Dashboard displayName="我的账户" initialTab={route.tab} section={route.section} cashOrigin={route.cashOrigin}/></AccessGate>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
