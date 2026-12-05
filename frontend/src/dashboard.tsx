'use client';
import {Button, ActionLink} from './modules/shared/controls';
import {useCallback, useEffect, useRef, useState} from 'react';
import {AlertCircle, ArrowRight, CheckCheck, FileText, LockKeyhole, LogOut, Menu, RefreshCw, Upload, UserRound, X} from 'lucide-react';
import type {Row} from '@backend/accounting';
import {type Data, type Status, type Tab, tabs} from '@/modules/shared/ui';
import {useRouter} from '@/navigation';
import {Overview} from '@/modules/overview/page-view';
import {Positions} from '@/modules/positions/page-view';
import {Options} from '@/modules/options/page-view';
import {Cash} from '@/modules/cash/page-view';
import {DataPage} from '@/modules/data/page-view';
import {FlexConnection} from '@/modules/data/flex-connection';
import {Detail} from '@/modules/shared/position-detail';
import {useMarket, MarketPanel, MarketConnectionStatus} from '@/modules/shared/market-panel';
import {beijingDate} from '@/modules/shared/time';

const menuLabels: Record<Tab, string> = {overview: '总览', positions: '持仓', options: '期权', cash: '现金', data: '数据'};
const pageLabels: Record<Tab, string> = {overview: '账户总览', positions: '我的持仓', options: '期权工作台', cash: '现金流水', data: '数据与连接'};

export default function Dashboard({displayName, initialTab = 'overview'}: {displayName: string; initialTab?: Tab}) {
  const router = useRouter();
  const tab = initialTab;
  const [data, setData] = useState<Data | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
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
  const market = useMarket(data?.snapshotId);
  const closeDetail = useCallback(() => setDetail(null), []);

  const refresh = useCallback(async () => {
    try {
      const signal = AbortSignal.timeout(15000);
      const [response, statusResponse] = await Promise.all([
        fetch('/api/v1/data', {cache: 'no-store', signal}),
        fetch('/api/v1/status', {cache: 'no-store', signal}),
      ]);
      if (!response.ok) throw Error(response.status === 401 ? '会话已过期，请重新登录' : '数据暂时无法读取，请重试');
      setData(await response.json());
      if (statusResponse.ok) setStatus(await statusResponse.json());
      setError('');
    } catch (e) {
      setError((e as Error).name === 'TimeoutError' ? '读取超时，请检查本地服务后重试' : (e as Error).message);
    } finally {setLoading(false);}
  }, []);

  useEffect(() => {void refresh();}, [refresh]);
  useEffect(() => {
    if (!status?.jobs.some(job => job.status === 'queued' || job.status === 'running')) return;
    const timer = setInterval(() => {void refresh();}, 3000);
    return () => clearInterval(timer);
  }, [status, refresh]);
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
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({block: 'start'});
  }, [tab, loading]);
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
    router.push((id === 'overview' ? '/' : '/' + id) + (section ? '#' + section : ''));
    if (section) requestAnimationFrame(() => document.getElementById(section)?.scrollIntoView({block: 'start'}));
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true); setError('');
    try {
      const hashes: string[] = [];
      for (const file of Array.from(files)) {
        if (!file.name.toLowerCase().endsWith('.xml') || file.size > 20 * 1024 * 1024) throw Error('请上传 20 MB 以内的 Flex XML 文件');
        const response = await fetch('/api/v1/sources?name=' + encodeURIComponent(file.name), {
          method: 'POST', headers: {'Content-Type': 'application/xml'}, body: file,
        });
        const body = await response.json() as {message?: string; hash: string};
        if (!response.ok) throw Error(body.message || '上传失败');
        hashes.push(body.hash);
      }
      const response = await fetch('/api/v1/imports', {
        method: 'POST', headers: {'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID()}, body: JSON.stringify({hashes}),
      });
      const body = await response.json() as {message?: string};
      if (!response.ok) throw Error(body.message || '创建导入任务失败');
      setNotice('报表已归档，正在后台核算。通过对账后将自动更新。');
      navigate('data'); await refresh();
    } catch (e) {setError((e as Error).message);}
    finally {setUploading(false); if (uploadRef.current) uploadRef.current.value = '';}
  }

  const latest = data?.days.at(-1);
  return <div className={'app-shell fomo-shell page-' + tab}>
    <a href="#main-content" className="skip-link">跳至主要内容</a>
    <aside ref={sidebarRef} className={'sidebar ' + (mobile ? 'mobile-open' : '')} aria-label="应用导航">
      <div className="brand-row"><a className="brand" href="/" aria-label="fomo 首页"><img src="/brand/fomo.png" alt="" width={64} height={64}/><span>fomo</span></a>
        <Button variant="ghost" size="icon" className="sidebar-close" aria-label="关闭导航" onClick={() => {setMobile(false); menuButton.current?.focus();}}><X size={22}/></Button>
      </div>
      <nav aria-label="主导航">{tabs.map(item => <Button variant="navigation" key={item.id} onClick={() => navigate(item.id)}
        className={tab === item.id ? 'active' : ''} aria-current={tab === item.id ? 'page' : undefined}>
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
        <div className="topbar-right"><time className="beijing-date" dateTime={beijingDate(now).replaceAll('.', '-')}>{beijingDate(now)}<span> · 北京时间</span></time><span className="topbar-divider"/>
          <MarketConnectionStatus market={market}/><Button variant="ghost" size="small" className="connection-link" onClick={() => navigate('data', 'market-connection')}>查看连接</Button>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        {error && <div className="alert error" role="alert"><AlertCircle size={19}/><span>{error}</span>
          {error.includes('会话') && <ActionLink href={'/signin-with-chatgpt?return_to=' + encodeURIComponent(window.location.pathname)} target="_top">登录 ChatGPT</ActionLink>}
          <Button variant="secondary" onClick={() => void refresh()}>重新读取</Button>
        </div>}
        {notice && <div className="alert success" role="status"><CheckCheck size={18}/>{notice}</div>}
        {tab === 'data' && <div className="data-page-actions"><p>更新报表、连接行情，核对每一笔数据。</p><Button variant="primary" disabled={uploading} onClick={() => uploadRef.current?.click()}>
          {uploading ? <RefreshCw size={16} className="spin"/> : <Upload size={16}/>}导入报表</Button></div>}
        <input ref={uploadRef} type="file" multiple accept=".xml,application/xml,text/xml" onChange={event => void upload(event.target.files)} hidden/>
        {loading ? <div className="loading" role="status"><RefreshCw className="spin"/>正在读取你的投资数据…</div>
          : !data || !latest ? <>
            {!error && <section className="panel empty-start"><FileText size={42}/><h2>添加你的第一份报表</h2><p>导入 IBKR Activity Flex XML，核验完成后查看账户表现与持仓盈亏。</p><Button variant="primary" disabled={uploading} onClick={() => uploadRef.current?.click()}><Upload size={17}/>选择 XML 报表</Button></section>}
            {tab === 'data' && !error && <FlexConnection onChange={refresh}/>}
          </> : <>
            {tab === 'overview' && <Overview data={data} latest={latest} onTab={navigate} onDetail={setDetail}/>}
            {tab === 'positions' && <Positions data={data} onDetail={setDetail}/>}
            {tab === 'options' && <Options data={data} onDetail={setDetail}/>}
            {tab === 'cash' && <Cash data={data}/>}
            {tab === 'data' && <DataPage data={data} status={status} refresh={refresh} notify={setNotice} market={market}/>}
            {(tab === 'positions' || tab === 'options') && <details className="reference-market"><summary>查看行情与参考估值<ArrowRight size={16}/></summary><MarketPanel market={market} optionsOnly={tab === 'options'} onDetail={setDetail}/></details>}
            <footer><span>IBKR Activity Flex · USD 基础币种 · 日终账本</span><Button variant="ghost" size="small" onClick={() => navigate('data')}>历史样本核验通过 · 查看对账<ArrowRight size={13}/></Button></footer>
          </>}
      </main>
    </div>
    {detail && data && <Detail row={detail} data={data} close={closeDetail}/>}
  </div>;
}
