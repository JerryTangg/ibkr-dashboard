'use client';
import {Button, ActionLink} from './modules/shared/controls';
import {useCallback, useEffect, useRef, useState} from 'react';
import {AlertCircle, ArrowRight, CheckCheck, FileText, LockKeyhole, LogOut, Menu, RefreshCw, Upload, UserRound, X} from 'lucide-react';
import type {Row} from '@backend/accounting';
import {type Tab, date, tabs} from '@/modules/shared/ui';
import {useRouter} from '@/navigation';
import {Overview} from '@/modules/overview/page-view';
import {Positions} from '@/modules/positions/page-view';
import {Options} from '@/modules/options/page-view';
import {CashTransactions} from '@/modules/cash/page-view';
import {WatchlistWorkspace} from '@/modules/watchlist/workspace';
import {Reports} from '@/modules/reports/page-view';
import {DataPage} from '@/modules/data/page-view';
import {Detail} from '@/modules/shared/position-detail';
import {useMarket} from '@/modules/shared/market-panel';
import {beijingDate} from '@/modules/shared/time';
import {apiFetch} from './modules/access/transport';
import {AccountUpdateStatus} from './modules/data/account-update-status';
import {createPageReader, type PageResult, type PageName} from './modules/data/page-reader';
import type {OverviewData,PositionsData,OptionsData} from '@backend/ledger-view-types';

const menuLabels: Record<Tab, string> = {overview: '总览', watchlist: '自选', positions: '持仓', options: '期权', reports: '报表', data: '数据', 'cash-transactions': '资金流水'};
const pageLabels: Record<Tab, string> = {overview: '账户总览', watchlist: '自选', positions: '我的持仓', options: '期权', reports: '报表', data: '数据与连接', 'cash-transactions': '资金流水'};

export default function Dashboard({displayName, initialTab = 'overview', section = '', cashOrigin = 'positions', researchId}: {displayName: string; initialTab?: Tab; section?: string; cashOrigin?: 'overview' | 'positions'; researchId?:string}) {
  const router = useRouter();
  const tab = initialTab;
  const activeTab = tab === 'cash-transactions' ? cashOrigin : tab;
  const page:PageName = tab==='cash-transactions'?'data':tab==='watchlist'||tab==='reports'?null:tab;
  const [result, setResult] = useState<PageResult>({page:null,data:null});
  const data = result.page===page ? result.data : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mobile, setMobile] = useState(false);
  const [detail, setDetail] = useState<Row | null>(null);
  const [uploading, setUploading] = useState(false);
  const [now, setNow] = useState(Date.now());
  const uploadRef = useRef<HTMLInputElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const ledgerReader = useRef<ReturnType<typeof createPageReader> | null>(null);
  const displayedSnapshot = useRef<string | null>(null);
  const needsLedger = tab !== 'watchlist' && tab !== 'reports';
  const market = useMarket(['positions','options','data'].includes(tab) ? data?.snapshotId : undefined);
  const closeDetail = useCallback(() => setDetail(null), []);

  const refresh = useCallback(async () => {await ledgerReader.current?.refresh();}, []);
  useEffect(() => {
    const reader=createPageReader(next=>{
      const snapshotId=next.data?.snapshotId ?? null;
      if (displayedSnapshot.current!==snapshotId) setDetail(null);
      displayedSnapshot.current=snapshotId;
      setResult(next);
    },message=>{setError(message);setLoading(false);});
    ledgerReader.current=reader;
    return ()=>{reader.stop();ledgerReader.current=null;};
  }, []);
  useEffect(()=>{setLoading(true);setError('');setDetail(null);void ledgerReader.current?.setPage(page);},[page,tab]);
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
    if (section && !loading) requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({block: 'start'}));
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

  function navigate(id: Tab, section?: string) {
    setMobile(false); setDetail(null);
    router.push((id === 'overview' ? '/' : id === 'cash-transactions' ? '/cash/transactions' : '/' + id) + (section ? '#' + section : ''));
    if (section) requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({block: 'start'}));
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

  return <div className={'app-shell fomo-shell page-' + tab + (researchId?' page-stock-research':'')}>
    <a href="#main-content" className="skip-link">跳至主要内容</a>
    <aside ref={sidebarRef} className={'sidebar ' + (mobile ? 'mobile-open' : '')} aria-label="应用导航">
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
    </aside>
    {mobile && <Button variant="bare" className="sidebar-overlay" aria-label="关闭导航遮罩" onClick={() => setMobile(false)}/>}
    <div className="workspace">
      <header className="topbar">
        <div className="page-title-row"><Button ref={menuButton} variant="ghost" size="icon" className="mobile-toggle" aria-label="打开导航" aria-expanded={mobile} onClick={() => setMobile(!mobile)}><Menu size={23}/></Button><h1>{pageLabels[tab]}</h1></div>
        <div className="topbar-right"><time className="beijing-date" dateTime={beijingDate(now).replaceAll('.', '-')}>{beijingDate(now)}<span> · 北京时间</span></time></div>
      </header>
      <main id="main-content" tabIndex={-1}>
        <AccountUpdateStatus refresh={refresh} onDetails={() => navigate('data', 'report-connection')}/>
        {error && needsLedger && <div className="alert error" role="alert"><AlertCircle size={19}/><span>{error}</span>
          {error.includes('会话') && <ActionLink href={'/signin-with-chatgpt?return_to=' + encodeURIComponent(window.location.pathname)} target="_top">登录 ChatGPT</ActionLink>}
          <Button variant="secondary" onClick={() => void refresh()}>重新读取</Button>
        </div>}
        {notice && <div className="alert success" role="status"><CheckCheck size={18}/>{notice}</div>}
        <input ref={uploadRef} type="file" multiple accept=".xml,application/xml,text/xml" onChange={event => void upload(event.target.files)} hidden/>
        {tab === 'watchlist' ? <WatchlistWorkspace researchId={researchId}/>
          : tab === 'reports' ? <Reports onSettings={() => navigate('data', 'report-connection')}/>
          : loading ? <div className="loading" role="status"><RefreshCw className="spin"/>正在读取你的投资数据…</div>
          : tab === 'data' ? <DataPage data={data} refresh={refresh} market={market} section={section} onImport={() => uploadRef.current?.click()} uploading={uploading}/>
          : !data ? <>
            {!error && <section className="panel empty-start"><FileText size={42}/><h2>添加你的第一份报表</h2><p>导入 IBKR Activity Flex XML，核验完成后查看账户表现与持仓盈亏。</p><Button variant="primary" disabled={uploading} onClick={() => uploadRef.current?.click()}><Upload size={17}/>选择 XML 报表</Button></section>}
          </> : <>
            {tab === 'overview' && <Overview data={data as OverviewData} latest={(data as OverviewData).latest} onTab={navigate} onDetail={setDetail}/>}
            {tab === 'positions' && <Positions data={data as PositionsData} market={market} onDetail={setDetail} onCashActivity={() => navigateCash('positions')}/>}
            {tab === 'cash-transactions' && <CashTransactions snapshotId={data.snapshotId} reader={ledgerReader.current!} onChanged={refresh} origin={cashOrigin} onBack={() => navigate(cashOrigin, cashOrigin === 'positions' ? 'cash' : undefined)}/>}
            {tab === 'options' && <Options data={data as OptionsData} market={market} onDetail={setDetail}/>}
            {tab !== 'positions' && tab !== 'options' && tab !== 'overview' && tab !== 'cash-transactions' && <footer><span>账户数据截至 {date(data.asOf)} · 日终账本</span></footer>}
          </>}
      </main>
    </div>
    {detail && data && <Detail row={detail} snapshotId={data.snapshotId} reader={ledgerReader.current!} onChanged={refresh} close={closeDetail} hideAsOf={tab === 'options'}/>}
  </div>;
}
