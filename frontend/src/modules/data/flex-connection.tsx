'use client';
import {useCallback, useEffect, useRef, useState} from 'react';
import {ChevronDown, RefreshCw, ShieldCheck, Upload} from 'lucide-react';
import {Button, TextInput} from '../shared/controls';
import {date} from '../shared/ui';
import {apiFetch} from '../access/transport';

type Connection = {
  configured: boolean; encryptionReady: boolean; queryId: string | null; tokenMask: string | null; expiresAt: string | null;
  jobs: {id: string; status: string; stage: string; error_message: string | null; created_at: string;
    next_attempt_at: number; import_status: string | null; import_error: string | null}[];
};

const updating = (state: Connection | null) => !!state?.jobs.some(job =>
  ['queued', 'running', 'waiting'].includes(job.status) || ['queued', 'running'].includes(job.import_status || ''));

export function FlexConnection({onChange, asOf, section, onImport, uploading}: {
  onChange: () => Promise<void>; asOf?: string; section: string; onImport: () => void; uploading: boolean;
}) {
  const [state, setState] = useState<Connection | null>(null);
  const [open, setOpen] = useState(!asOf || section === 'report-connection');
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState('');
  const [queryId, setQueryId] = useState('');
  const [expiry, setExpiry] = useState('');
  const [message, setMessage] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const previouslyUpdating = useRef(false);
  const load = useCallback(async (signal?:AbortSignal) => {
    try {
      const timeout = AbortSignal.timeout(12000);
      const response = await apiFetch('/api/v1/connection', {cache: 'no-store', signal: signal ? AbortSignal.any([signal,timeout]) : timeout});
      if (!response.ok) throw Error(response.status === 401 ? '会话已过期，请重新登录' : '连接状态暂时无法读取');
      const connection = await response.json() as Connection;
      if (signal?.aborted) return;
      setState(connection);
      setLoadError('');
    } catch (error) {
      if (signal?.aborted) return;
      setLoadError((error as Error).name === 'TimeoutError' ? '读取连接超时，请重试' : (error as Error).message);
    }
  }, []);
  const active = updating(state);
  useEffect(() => {const controller=new AbortController(); void load(controller.signal); return ()=>controller.abort();}, [load]);
  useEffect(() => {if (section === 'report-connection') setOpen(true);}, [section]);
  useEffect(() => {
    const wasUpdating = previouslyUpdating.current;
    previouslyUpdating.current = active;
    if (!active) {
      if (wasUpdating) void onChange();
      return;
    }
    const controller = new AbortController();
    async function poll() {
      await load(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(poll, 4000);
    }
    let timer = setTimeout(poll, 4000);
    return () => {controller.abort(); clearTimeout(timer);};
  }, [active, load, onChange]);

  async function action(path: string, body: unknown) {
    setBusy(path); setMessage('');
    try {
      const response = await apiFetch(`/api/v1/${path}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      const result = await response.json() as {message?: string};
      if (!response.ok) throw Error(result.message || '操作未完成');
      setMessage(path === 'sync' ? '已请求更新账户数据。' : path === 'connection' ? '连接已保存，可更新账户数据。' : '连接已停用。');
      setToken(''); setEditing(false);
      await load(); await onChange();
    } catch (error) {setMessage((error as Error).message);}
    finally {setBusy('');}
  }
  const job = state?.jobs[0];
  const jobLabel = job?.import_status === 'published' ? '账户数据已更新'
    : job?.import_status === 'quarantined' ? '本次更新需要检查，继续使用上次数据'
    : job?.import_status === 'failed' || job?.status === 'needs_attention' ? '本次更新未完成'
    : job ? ({queued: '等待更新', running: '正在获取账户数据', waiting: '等待 IBKR 生成数据', downloaded: '正在处理账户数据', cancelled: '更新已停止'})[job.status] || job.stage : '';

  return <details id="report-connection" className="data-account-panel" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span><strong>账户数据</strong><small>{asOf ? `截至 ${date(asOf)} · IBKR Flex 日终数据` : '尚未添加账户数据'}</small></span>
      <span className="data-account-action">{active ? '更新中' : '更新与设置'}<ChevronDown size={16} aria-hidden="true"/></span>
    </summary>
    <div className="data-account-body">
      <p className="data-account-description">持仓数量、成本和现金通过此处更新，现价随行情自动更新。</p>
      <div className="data-account-toolbar">
        <div><strong>IBKR Flex</strong><span>{loadError ? '状态未知' : state ? state.configured ? '已配置' : '未配置' : '正在读取连接…'}</span></div>
        <div className="data-account-buttons">
          {state?.configured && <Button variant="primary" disabled={!!busy || active || !!loadError} onClick={() => void action('sync', {})}>
            <RefreshCw size={14} className={busy === 'sync' || active ? 'spin' : ''}/>{active ? '正在更新' : '更新账户数据'}
          </Button>}
          <Button variant="secondary" disabled={!state || !!busy || !!loadError} aria-expanded={editing} aria-controls="flex-connection-form" onClick={() => {
            setEditing(!editing); setToken(''); setQueryId(state?.queryId || ''); setExpiry(state?.expiresAt || '');
          }}>{editing ? '收起设置' : state?.configured ? '连接设置' : '配置连接'}</Button>
        </div>
      </div>
      {loadError && <div className="data-account-feedback" role="status"><span>{loadError}</span><Button variant="ghost" size="small" onClick={() => void load()}>重试</Button></div>}
      {editing && <form id="flex-connection-form" className="data-account-form" onSubmit={event => {
        event.preventDefault(); void action('connection', {token, queryId, expiresAt: expiry || undefined});
      }}>
        <div className="data-account-fields">
          <label>Flex Token<TextInput required type="password" inputMode="numeric" autoComplete="off" value={token} onChange={event => setToken(event.target.value.trim())} placeholder="输入 Flex Token" minLength={10} maxLength={100}/></label>
          <label>Query ID<TextInput required inputMode="numeric" value={queryId} onChange={event => setQueryId(event.target.value.trim())} placeholder="查询 ID" maxLength={20}/></label>
          <label>Token 到期日（可选）<TextInput type="date" value={expiry} onChange={event => setExpiry(event.target.value)}/></label>
        </div>
        <p className="data-account-help">在 IBKR 的 Flex Queries 中开启 Web Service，使用 XML 日报模板。<a href="https://www.ibkrguides.com/clientportal/performanceandstatements/flex-web-service.htm" target="_blank" rel="noreferrer">配置说明</a></p>
        <div className="data-account-form-actions"><span><ShieldCheck size={14}/>Token 加密保存</span><Button type="submit" variant="primary" disabled={!!busy || !state?.encryptionReady}>保存连接</Button></div>
        {!state?.encryptionReady && <p className="negative">服务器尚未配置凭证加密密钥，暂时无法保存。</p>}
        {state?.configured && <Button variant="danger" size="small" disabled={!!busy || active} onClick={() => void action('connection/disconnect', {})}>停用连接并移除 Token</Button>}
      </form>}
      {message && <p className="data-account-feedback" role="status">{message}</p>}
      {job && <p className="data-account-job" role="status">{jobLabel}{(job.import_error || job.error_message) && <small>{job.import_error || job.error_message}</small>}</p>}
      <p className="data-account-hint">打开看板后自动检查账户日报，也可手动更新。账户报表为日终数据。</p>
      {!asOf && <Button variant="ghost" disabled={uploading} onClick={onImport}><Upload size={14}/>{uploading ? '正在导入…' : '或导入 XML 文件'}</Button>}
    </div>
  </details>;
}
