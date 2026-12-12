'use client';
import {Button, ActionLink} from './modules/shared/controls';
import {useCallback, useEffect, useRef, useState} from 'react';
import {AlertCircle, ArrowRight, CheckCheck, FileText, LockKeyhole, LogOut, Menu, RefreshCw, Upload, UserRound, X} from 'lucide-react';
import type {Row} from '@backend/accounting';
import {type Tab, date, tabs} from '@/modules/shared/ui';
import {useRouter} from '@/navigation';
import {PhoneHeader, PhoneMore, PhoneReadFailure, usePhoneNavigation} from './modules/iphone/shell';
import {phoneSelection} from './modules/iphone/navigation';
import {useMarket} from '@/modules/shared/market-panel';
import {beijingDate} from '@/modules/shared/time';
import {accessTransport, apiFetch} from './modules/access/transport';
import {AccountUpdateStatus} from './modules/data/account-update-status';
import {createPageReader, type PageReader, type PageResult, type PageName} from './modules/data/page-reader';
import type {OverviewData,PositionsData,OptionsData} from '@backend/ledger-view-types';
import {parseChartEntry, reportSettingsReturn} from './modules/reports/chart-entry';

import {deferredModule} from './modules/shared/lazy-module';
const Overview=deferredModule(()=>import('@/modules/overview/page-view').then(module=>({default:module.Overview})),'总览');
const Positions=deferredModule(()=>import('@/modules/positions/page-view').then(module=>({default:module.Positions})),'持仓');
const Options=deferredModule(()=>import('@/modules/options/page-view').then(module=>({default:module.Options})),'期权');
const CashTransactions=deferredModule(()=>import('@/modules/cash/page-view').then(module=>({default:module.CashTransactions})),'资金流水');
const WatchlistWorkspace=deferredModule(()=>import('@/modules/watchlist/workspace').then(module=>({default:module.WatchlistWorkspace})),'自选');
const Reports=deferredModule(()=>import('@/modules/reports/page-view').then(module=>({default:module.Reports})),'报表');
const DataPage=deferredModule(()=>import('@/modules/data/page-view').then(module=>({default:module.DataPage})),'数据与连接');
const Detail=deferredModule(()=>import('@/modules/shared/position-detail').then(module=>({default:module.Detail})),'合约详情');
const PhoneOverview=deferredModule(()=>import('./modules/iphone/overview').then(module=>({default:module.PhoneOverview})),'总览');

const menuLabels: Record<Tab, string> = {more:'更多', overview: '总览', watchlist: '自选', positions: '持仓', options: '期权', reports: '报表', data: '数据', 'cash-transactions': '资金流水'};
const pageLabels: Record<Tab, string> = {more:'更多', overview: '账户总览', watchlist: '自选', positions: '我的持仓', options: '期权', reports: '报表', data: '数据与连接', 'cash-transactions': '资金流水'};

export default function Dashboard({displayName, initialTab = 'overview', section = '', cashOrigin = 'positions', researchId, search = ''}: {displayName: string; initialTab?: Tab; section?: string; cashOrigin?: 'overview' | 'positions' | 'more'; researchId?:string; search?: string}) {
  const router = useRouter();
  const tab = initialTab;
  const activeTab = tab === 'cash-transactions' ? cashOrigin : tab;
  const page:PageName = tab==='cash-transactions'?'data':tab==='watchlist'||tab==='reports'||tab==='more'?null:tab;
  const [result, setResult] = useState<(PageResult & {reader:PageReader}) | null>(null);
  const data = result?.page===page ? result.data : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mobile, setMobile] = useState(false);
  const [detail, setDetail] = useState<Row | null>(null);
  const [uploading, setUploading] = useState(false);
  const [now, setNow] = useState(Date.now);
  // A tab switch must never paint the previous page's detail or retry state,
  // even when the two routes use the same snapshot header.
  const [previousTab,setPreviousTab] = useState(tab);
  if (previousTab !== tab) {
    setPreviousTab(tab); setLoading(true); setResult(null); setError(''); setDetail(null);
  }
  const uploadRef = useRef<HTMLInputElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const ledgerReader = useRef<PageReader | null>(null);
  const displayedSnapshot = useRef<string | null>(null);
  const needsLedger = page !== null;
  const chartReport = tab === 'reports' && Boolean(parseChartEntry(search));
  const reportReturn = tab === 'data' ? reportSettingsReturn(search) : null;
  const phone = usePhoneNavigation(chartReport || reportReturn ? 'overview' : phoneSelection(tab,cashOrigin), Boolean(detail));
  const analysis = tab === 'overview' && (new URLSearchParams(search).get('view') === 'analysis' || Boolean(parseChartEntry(search)));
  const settingsBack = reportReturn || (tab === 'data' && new URLSearchParams(search).get('from') === 'reports' ? '/reports' : null);
  const market = useMarket(['positions','options','data'].includes(tab) ? data?.snapshotId : undefined);
  const closeDetail = useCallback(() => setDetail(null), []);

  const refresh = useCallback(async () => {await ledgerReader.current?.refresh();}, []);
  const showReadFailure = phone && needsLedger && !data && !!error && tab !== 'data';
  useEffect(() => {
    const reader:PageReader=createPageReader(next=>{
      const snapshotId=next.data?.snapshotId ?? null;
      if (displayedSnapshot.current!==snapshotId) setDetail(null);
      displayedSnapshot.current=snapshotId;
      if (next.loading) setLoading(true);
      setResult({...next,reader});
    },message=>{setError(message);setLoading(false);});
    ledgerReader.current=reader;
    const resume = () => {if (!document.hidden && accessTransport.valid()) void reader.refresh();};
    window.addEventListener('online',resume);
    return ()=>{window.removeEventListener('online',resume);reader.stop();ledgerReader.current=null;};
  }, []);
  useEffect(()=>{void ledgerReader.current?.setPage(page);},[page,tab]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    document.title = 'fomo · ' + pageLabels[tab];
    if (section && !loading && tab !== 'positions' && tab !== 'data') {
      const frame = requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({block: 'start'}));
      return () => cancelAnimationFrame(frame);
    }
  }, [tab, section, loading, researchId]);
  useEffect(() => {
    if (!mobile) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    sidebarRef.current?.querySelector<HTMLButtonElement>('.sidebar-close')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {setMobile(false); menuButton.current?.focus();}
      if (event.key === 'Tab') {
        const controls = Array.from(sidebarRef.current?.querySelectorAll<HTMLElement>('a[href], button') || []);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {event.preventDefault(); last?.focus();}
        else if (!event.shiftKey && document.activeElement === last) {event.preventDefault(); first?.focus();}
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', onKey);};
  }, [mobile]);

  function navigate(id: Tab, anchor?: string) {
    setMobile(false); setDetail(null);
    router.push((id === 'overview' ? '/' : id === 'cash-transactions' ? '/cash/transactions' : '/' + id) + (anchor ? '#' + anchor : ''));
    if (id === tab && anchor && anchor === section) document.getElementById(anchor)?.scrollIntoView({block: 'start'});
  }

  function navigateCash(origin: 'overview' | 'positions') {
    setMobile(false); setDetail(null);
    router.push('/cash/transactions?from=' + origin);
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true); setError('');
    try {
      const hashes: string[] = [];
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.xml') || file.size > 20 * 1024 * 1024) throw Error('请上传 20 MB 以内的 Flex XML 文件');
        const response = await apiFetch('/api/v1/sources?name=' + encodeURIComponent(file.name), {
          method: 'POST', headers: {'Content-Type': 'application/xml'}, body: file,
        });
        const body = await response.json() as {message?: string; hash: string};
        if (!response.ok) throw Error(body.message || '上传失败');
        hashes.push(body.hash);
      }
      const response = await apiFetch('/api/v1/imports', {
        method: 'POST', headers: {'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID()}, body: JSON.stringify({hashes}),
      });
      const body = await response.json() as {message?: string};
      if (!response.ok) throw Error(body.message || '创建导入任务失败');
      setNotice('报表已归档，正在后台核算。通过对账后将自动更新。');
      navigate('data'); await refresh();
    } catch (e) {setError((e as Error).message);}
    finally {setUploading(false); if (uploadRef.current) uploadRef.current.value = '';}
  }

  return <div className={'app-shell fomo-shell page-' + tab + (researchId?' page-stock-research':'') + (phone?' iphone':'')}>
    <a href="#main-content" className="skip-link">跳至主要内容</a>
    {!phone && <aside ref={sidebarRef} className={'sidebar ' + (mobile ? 'mobile-open' : '')} aria-label="应用导航">
      <div className="brand-row"><a className="brand" href="/" aria-label="fomo 首页"><img src="/brand/fomo.png" alt="" width={64} height={64}/><span>fomo</span></a>
        <Button variant="ghost" size="icon" className="sidebar-close" aria-label="关闭导航" onClick={() => {setMobile(false); menuButton.current?.focus();}}><X size={22}/></Button>
      </div>
      <nav aria-label="主导航">{tabs.map(item => <Button variant="navigation" key={item.id} onClick={() => navigate(item.id)}
        className={activeTab === item.id ? 'active' : ''} aria-current={activeTab === item.id ? tab === 'cash-transactions' ? 'location' : 'page' : undefined}>
        <item.icon size={23}/>{menuLabels[item.id]}
      </Button>)}</nav>
      <div className="sidebar-bottom"><div className="private-account"><LockKeyhole size={14}/><span>私有账户空间</span></div>
        <div className="user"><span className="account-avatar"><UserRound size={21}/></span><div><strong>{displayName}</strong></div>
          <ActionLink variant="ghost" size="icon" href="/signout-with-chatgpt?return_to=/" target="_top" aria-label="退出登录"><LogOut size={18}/></ActionLink>
        </div>
      </div>
    </aside>}
    {mobile && <Button variant="bare" className="sidebar-overlay" aria-label="关闭导航遮罩" onClick={() => setMobile(false)}/>}
    <div className="workspace">
      {phone ? (!researchId && <PhoneHeader tab={tab} chartReport={chartReport} settingsBack={settingsBack}
        title={pageLabels[tab]} analysis={analysis} asOf={data?.asOf}/>) : <header className="topbar">
        <div className="page-title-row"><Button ref={menuButton} variant="ghost" size="icon" className="mobile-toggle" aria-label="打开导航" aria-expanded={mobile} onClick={() => setMobile(!mobile)}><Menu size={23}/></Button><h1>{pageLabels[tab]}</h1></div>
        <div className="topbar-right"><time className="beijing-date" dateTime={beijingDate(now).replaceAll('.', '-')}>{beijingDate(now)}<span> · 北京时间</span></time></div>
      </header>}
      <main id="main-content" tabIndex={-1}>
        {!phone && reportReturn && <Button variant="ghost" className="report-settings-return" onClick={() => router.push(reportReturn)}><ArrowRight size={16} style={{transform:'rotate(180deg)'}}/>继续查看本期报表</Button>}
        <AccountUpdateStatus refresh={refresh} onDetails={() => navigate('data', 'report-connection')} hideSuccess={showReadFailure}
          overviewDate={phone && tab==='overview' && !analysis ? data?.asOf : undefined}/>
        {error && needsLedger && !showReadFailure && <div className="alert error" role="alert"><AlertCircle size={19}/><span>{error}</span>
          {error.includes('会话') && <ActionLink href={'/signin-with-chatgpt?return_to=' + encodeURIComponent(window.location.pathname)} target="_top">登录 ChatGPT</ActionLink>}
          <Button variant="secondary" onClick={() => void refresh()}>重新读取</Button>
        </div>}
        {notice && <div className="alert success" role="status"><CheckCheck size={18}/>{notice}</div>}
        <input ref={uploadRef} type="file" multiple accept=".xml,application/xml,text/xml" onChange={event => void upload(event.target.files)} hidden/>
        {phone && tab === 'more' ? <PhoneMore/> : tab === 'watchlist' ? <WatchlistWorkspace researchId={researchId} preferQuotes={phone}/>
          : tab === 'reports' ? <Reports key={search} search={search} phone={phone}
            onSettings={() => phone ? router.push('/data?from=reports#report-connection') : navigate('data', 'report-connection')}/>
          : showReadFailure ? <PhoneReadFailure message={error} busy={loading} retry={()=>{setLoading(true);void refresh();}}/>
          : loading ? <div className="loading" role="status"><RefreshCw className="spin"/>正在读取你的投资数据…</div>
          : tab === 'data' ? <DataPage data={data} refresh={refresh} market={market} section={section} scrollTarget={section} onImport={() => uploadRef.current?.click()} uploading={uploading}/>
          : !data || !result ? <>
            {!error && <section className="panel empty-start"><FileText size={42}/><h2>添加你的第一份报表</h2><p>导入 IBKR Activity Flex XML，核验完成后查看账户表现与持仓盈亏。</p><Button variant="primary" disabled={uploading} onClick={() => uploadRef.current?.click()}><Upload size={17}/>选择 XML 报表</Button></section>}
          </> : <>
            {tab === 'overview' && phone && !analysis && <PhoneOverview data={data as OverviewData}
              reader={result.reader} onChanged={refresh} onDetail={setDetail} onPositions={()=>navigate('positions')}/>}
            {tab === 'overview' && (!phone || analysis) && <Overview data={data as OverviewData} latest={(data as OverviewData).latest} onTab={navigate} onDetail={setDetail} search={search}/>}
            {tab === 'positions' && <Positions data={data as PositionsData} scrollTarget={section} market={market} onDetail={setDetail} onCashActivity={() => navigateCash('positions')}/>}
            {tab === 'cash-transactions' && <CashTransactions snapshotId={data.snapshotId} reader={result.reader} onChanged={refresh} origin={cashOrigin} onBack={() => navigate(cashOrigin, cashOrigin === 'positions' ? 'cash' : undefined)}/>}
            {tab === 'options' && <Options data={data as OptionsData} market={market} onDetail={setDetail}/>}
            {tab !== 'positions' && tab !== 'options' && tab !== 'overview' && tab !== 'cash-transactions' && <footer><span>账户数据截至 {date(data.asOf)} · 日终账本</span></footer>}
          </>}
      </main>
    </div>
    {detail && data && result && <Detail row={detail} snapshotId={data.snapshotId} reader={result.reader} onChanged={refresh} close={closeDetail} hideAsOf={tab === 'options'}/>}
  </div>;
}
