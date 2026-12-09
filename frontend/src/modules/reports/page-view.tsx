import {useCallback, useEffect, useRef, useState} from 'react';
import {Tabs} from '@base-ui/react/tabs';
import {Dialog} from '@base-ui/react/dialog';
import {AlertCircle, Clock3, Download, FileText, History, RefreshCw, X} from 'lucide-react';
import type {ReportMetadata, ReportRange} from '@backend/reports';
import type {PublicReportJob} from '@backend/reports-store';
import {Button, Pagination} from '../shared/controls';
import {date} from '../shared/ui';
import {ReportDateRange} from './date-range';
import {ReportOverview} from './overview';
import {ReportReader, downloadReport} from './reader';
import {pendingJob, reportApi, reportTitle, type ReportList, type ReportView} from './api';
import {presetRange, rangeError} from './dates';
import {reportPollDelay, waitForReportPoll} from './polling';
import './reports.css';

type OpenReport = {job: PublicReportJob; report: ReportMetadata; readerId: string; group: string};
export function Reports({onSettings}: {onSettings: () => void}) {
  const [list, setList] = useState<ReportList | null>(null), [range, setRange] = useState<ReportRange>({from: '', to: ''});
  const [current, setCurrent] = useState<OpenReport | null>(null), [task, setTask] = useState<PublicReportJob | null>(null), [error, setError] = useState('');
  const [mode, setMode] = useState('overview'), [history, setHistory] = useState(false), [historyPage, setHistoryPage] = useState(1);
  const [loading, setLoading] = useState(true), [requesting, setRequesting] = useState(false), [opening, setOpening] = useState(false);
  const [pollStopped, setPollStopped] = useState(false), [pollRun, setPollRun] = useState(0), [message, setMessage] = useState('');
  const listVersion = useRef(0);
  const version = useRef(0), mounted = useRef(true), action = useRef(false), selectedTask = useRef<string | null>(null), initialized = useRef(false);
  const requestKey = useRef<{signature: string; key: string} | null>(null);
  const showReport = useCallback((job: PublicReportJob, report: ReportMetadata) => {
    setCurrent(previous => {
      if (previous && previous.report.version === report.version && (job.duplicateOf ?? job.id) === (previous.job.duplicateOf ?? previous.job.id)) {
        return {...previous, job, report};
      }
      return {job, report, readerId: job.id, group: ''};
    });
    sessionStorage.setItem('fomo:report-id', job.id);
  }, []);
  const setGroup = (group: string) => setCurrent(previous => previous ? {...previous, group} : null);
  const openReport = useCallback(async (id: string, signal?: AbortSignal) => {
    const v = ++version.current; setOpening(true);
    try {
      const next = await reportApi<ReportView>('/' + id, {signal});
      if (!mounted.current || signal?.aborted || v !== version.current) return;
      if (next.report) showReport(next.job, next.report);
      else {setTask(next.job); selectedTask.current = id; setPollStopped(false);}
      setError('');
    } catch (e) {if (mounted.current && !signal?.aborted && v === version.current) setError((e as Error).message);}
    finally {if (mounted.current && v === version.current) setOpening(false);}
  }, [showReport]);
  const reloadList = useCallback(async (page = 1, signal?: AbortSignal) => {
    const generation = ++listVersion.current;
    const value = await reportApi<ReportList>('?page=' + page, {signal});
    if (!mounted.current || signal?.aborted || generation !== listVersion.current) return;
    setList(value);
    if (!initialized.current) {
      initialized.current = true; setRange(presetRange('last', value.latestDate));
      const saved = sessionStorage.getItem('fomo:report-id');
      const pending = value.jobs.find(pendingJob);
      if (pending) {setTask(pending); selectedTask.current = pending.id;}
      if (saved) await openReport(saved, signal);
      else {const latest = value.jobs.find(j => j.status === 'ready'); if (latest) await openReport(latest.id, signal);}
      const savedMode = sessionStorage.getItem('fomo:report-mode'); if (savedMode === 'details') setMode('details');
    }
  }, [openReport]);
  useEffect(() => {
    mounted.current = true; const controller = new AbortController();
    void reloadList(1, controller.signal).catch(e => {if (!controller.signal.aborted) setError(e.message);}).finally(() => {if (!controller.signal.aborted) setLoading(false);});
    return () => {mounted.current = false; version.current++; controller.abort();};
  }, [reloadList]);
  useEffect(() => {
    if (!task || !pendingJob(task)) return;
    const id = task.id, controller = new AbortController();
    const watch = async (job: PublicReportJob) => {
      let remainingMs = 5 * 60 * 1000;
      while (!controller.signal.aborted) {
        const delay = reportPollDelay(job);
        await waitForReportPoll(delay, controller.signal);
        if (controller.signal.aborted) return;
        const started = performance.now();
        const next = await reportApi<ReportView>('/' + id, {signal: controller.signal});
        if (controller.signal.aborted) return;
        setTask(next.job);
        if (next.report) {
          if (selectedTask.current === id) {version.current++; setOpening(false); showReport(next.job, next.report);}
          else setMessage('新报表已获取，可在历史报表中打开');
          void reloadList(historyPage).catch(() => {}); return;
        }
        if (next.job.status === 'failed') {setError(next.job.error || '获取未完成，请重试'); return;}
        remainingMs -= delay + performance.now() - started;
        if (remainingMs <= 0) {setPollStopped(true); return;}
        job = next.job;
      }
    };
    void watch(task).catch(e => {if (!controller.signal.aborted) {setError((e as Error).message); setPollStopped(true);}});
    return () => controller.abort();
    // The job id remains stable while its stage changes.
  }, [task?.id, pollRun, reloadList, historyPage, showReport]);
  async function request(refresh = false) {
    if (!list || action.current) return;
    const invalid = rangeError(range.from, range.to, list.latestDate); if (invalid) {setError(invalid); return;}
    if (!list.configured) {onSettings(); return;}
    const selection = ++version.current;
    setOpening(false);
    action.current = true; setRequesting(true); setError(''); setMessage('');
    const signature = `${range.from}:${range.to}:${refresh}`;
    if (requestKey.current?.signature !== signature) requestKey.current = {signature, key: crypto.randomUUID()};
    try {
      const job = await reportApi<PublicReportJob>('', {method: 'POST', headers: {'Content-Type': 'application/json', 'Idempotency-Key': requestKey.current.key}, body: JSON.stringify({...range, refresh})});
      if (!mounted.current) return;
      requestKey.current = null; setTask(job); setPollStopped(false); setPollRun(v => v + 1);
      if (selection === version.current) {
        selectedTask.current = job.id;
        if (job.status === 'ready' && current?.job.id !== job.id) await openReport(job.id);
      }
      if (job.status === 'failed') setError(job.error || '获取未完成，请重试');
    } catch (e) {if (mounted.current) setError((e as Error).message);}
    finally {action.current = false; if (mounted.current) setRequesting(false);}
  }
  const changeMode = (value: string) => {setMode(value); sessionStorage.setItem('fomo:report-mode', value);};
  const report = current?.report;
  const changeHistoryPage = (page: number) => {setHistoryPage(page); void reloadList(page).catch(e => setError(e.message));};
  return <div className="reports-page">
    <ReportDateRange value={range} onChange={setRange} latest={list?.latestDate || ''} busy={requesting || !!task && pendingJob(task)} onSubmit={() => void request()}/>
    {error && <div className="report-notice error" role="alert"><AlertCircle size={17}/><span>{error}</span><Button variant="ghost" size="small" onClick={() => {setError(''); if (!list) {setLoading(true); void reloadList().catch(e => setError(e.message)).finally(() => setLoading(false));} else if (task?.status === 'failed') void request(true);}}>重试</Button></div>}
    {list && !list.configured && <div className="report-notice"><span>尚未配置报表连接，已保存的报表仍可查看。</span><Button onClick={onSettings}>配置报表连接</Button></div>}
    {task && pendingJob(task) && <div className="report-progress" role="status"><RefreshCw size={17} className="spin"/><span>{date(task.from)} — {date(task.to)} · {task.stage}</span>{pollStopped ? <Button onClick={() => {setPollStopped(false); setPollRun(v => v + 1);}}>继续检查</Button> : <small>可以离开，返回后继续查看</small>}</div>}
    {message && <p role="status" className="report-notice">{message}</p>}
    {(loading || opening) && !report ? <div className="report-empty" role="status"><RefreshCw size={24} className="spin"/><p>正在读取报表…</p></div> : report && current ? <>
      <div className="report-identity"><div><h2>{reportTitle(current.job)}</h2><p>{date(report.requested.from)} — {date(report.requested.to)} <span className="report-ready">· 可查看</span></p>
        {report.coverage && (report.coverage.from !== report.requested.from || report.coverage.to !== report.requested.to) && <small>实际日报 {date(report.coverage.from)} — {date(report.coverage.to)}</small>}</div>
        <div><Button onClick={() => {setHistory(true); changeHistoryPage(1);}}><History size={16}/>历史报表</Button><Button onClick={() => {void downloadReport(report.hash).catch(e => setError(e.message));}}><Download size={16}/>下载原始报表</Button></div>
      </div>
      {report.issues.map(issue => <p role="status" className="report-notice" key={issue}>{issue}</p>)}
      <Tabs.Root value={mode} onValueChange={changeMode}><Tabs.List className="report-main-tabs" aria-label="报表内容视图"><Tabs.Tab value="overview">图表概览</Tabs.Tab><Tabs.Tab value="details">报表明细</Tabs.Tab></Tabs.List>
        <Tabs.Panel value="overview"><ReportOverview key={current.readerId} report={report} onIncome={key => {setGroup(key); changeMode('details');}}/></Tabs.Panel>
        <Tabs.Panel value="details"><ReportReader key={current.readerId} id={current.readerId} report={report} initialGroup={current.group} onGroupClear={() => setGroup('')}/></Tabs.Panel>
      </Tabs.Root>
    </> : <div className="report-empty"><FileText size={42}/><h2>选择时间，获取你的报表</h2><p>获取后，可查看期间表现和详细记录</p>{!!list?.jobs.length && <Button onClick={() => {setHistory(true); changeHistoryPage(1);}}>查看历史报表</Button>}</div>}
    <Dialog.Root open={history} onOpenChange={setHistory}><Dialog.Portal><Dialog.Backdrop className="report-drawer-backdrop"/><Dialog.Popup className="report-history">
      <div className="report-detail-title"><Dialog.Title>历史报表</Dialog.Title><Dialog.Close render={<Button size="icon" variant="ghost" aria-label="关闭历史报表"/>}><X size={20}/></Dialog.Close></div><Dialog.Description>选择已获取的报表继续阅读</Dialog.Description>
      <div className="report-history-list">{list?.jobs.map(j => <div key={j.id}><Button variant="bare" className="report-history-open" onClick={() => {selectedTask.current = null; setHistory(false); void openReport(j.id);}}><FileText size={20}/><span><strong>{reportTitle(j)}</strong><small>{date(j.from)} — {date(j.to)}</small><small>{new Date(j.createdAt).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai'})} · {j.status === 'ready' ? '可查看' : j.status === 'failed' ? '获取失败' : j.stage}</small></span></Button>
        <Button size="small" onClick={() => {setRange({from: j.from, to: j.to}); setHistory(false); setMessage('已选择该期间，点击获取报表或重新获取。');}}>选用期间</Button>
      </div>)}</div>
      {!list?.jobs.length && <p>暂无历史报表</p>}<Pagination page={historyPage} total={list?.total || 0} pageSize={20} onPageChange={changeHistoryPage} label="历史报表分页"/>
      {report && <Button onClick={() => {setRange(report.requested); setHistory(false); selectedTask.current = null; setMessage('已恢复当前报表期间，可点击重新获取。');}}>使用当前报表期间</Button>}
    </Dialog.Popup></Dialog.Portal></Dialog.Root>
    {report && <div className="report-bottom"><span><Clock3 size={13}/> 获取于 {new Date(current!.job.updatedAt).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai'})} · 北京时间</span><Button variant="ghost" size="small" disabled={requesting || !!task && pendingJob(task)} onClick={() => void request(true)}>重新获取所选期间</Button></div>}
  </div>;
}
