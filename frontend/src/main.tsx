import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import Dashboard from './dashboard';
import type {Tab} from './modules/shared/ui';
import './styles.css';
import './fomo.css';
import './modules/shared/controls.css';
function App(){
  const route=()=>{const v=window.location.pathname.slice(1);return ['positions','options','cash','data'].includes(v)?v as Tab:'overview';};
  const [tab,setTab]=useState<Tab>(route);
  useEffect(()=>{const update=()=>setTab(route());window.addEventListener('popstate',update);return()=>window.removeEventListener('popstate',update);},[]);
  return <Dashboard displayName="我的账户" initialTab={tab}/>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
