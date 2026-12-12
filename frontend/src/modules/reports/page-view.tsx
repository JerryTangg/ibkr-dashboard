import {useCallback, useEffect, useRef, useState} from 'react';
import {AlertCircle, ArrowLeft, CalendarDays, ChevronDown, Clock3, FileText, RefreshCw} from 'lucide-react';
import type {ReportMetadata, ReportRange} from '@backend/reports';
import type {PublicReportJob} from '@backend/reports-store';
import {Button} from '../shared/controls';
import {date} from '../shared/ui';
import {ReportDateRange} from './date-range';
import {pendingJob, reportApi, type ReportList, type ReportView} from './api';
import {presetRange, rangeError} from './dates';
import {reportPollDelay, waitForReportPoll} from './polling';
import './reports.css';

import {ReportContent, type OpenReport} from './content';
import {ReportHistory} from './history';
import {isChartEntry, parseChartEntry} from './chart-entry';
import {PeriodReports} from './period-page';
import {downloadReport} from './reader';
import {createReportSubmissions, retryReportRequest, reportRetryLabel, type ReportFailure, type ReportRequest} from './request-context';
import {useRouter} from '../../navigation';

export function Reports({onSettings, search = '', phone=false}: {onSettings: () => void; search?: string; phone?:boolean}) {
  const entry = parseChartEntry(search), router = useRouter();
  if (isChartEntry(search)) return entry ? <PeriodReports entry={entry}/> : <div className="reports-page"><Button onClick={() => router.push('/')}><ArrowLeft size={16}/>返回走势图</Button><p role="alert" className="report-notice error">图表期间无效，请返回走势图重新选择。</p></div>;
  return <StandardReports onSettings={onSettings} search={search} phone={phone}/>;
}
function StandardReports({onSettings, search, phone}: {onSettings: () => void; search: string; phone:boolean}) {
  const query = new URLSearchParams(search), initialRange = query.has('from') || query.has('to') ? {from: query.get('from') || '', to: query.get('to') || ''} : null;
  const initialId = /^[a-f0-9-]{36}$/.test(query.get('report') || '') ? query.get('report') : null;
  const [list, setList] = useState<ReportList | null>(null), [range, setRange] = useState<ReportRange>({from: '', to: ''});
  const [current, setCurrent] = useState<OpenReport | null>(null), [task, setTask] = useState<PublicReportJob | null>(null);
  const [failure, setFailure] = useState<ReportFailure | null>(null), [readFailure, setReadFailure] = useState<ReportFailure | null>(null);
  const [mode, setMode] = useState('overview'), [history, setHistory] = useState(false);
  const [loading, setLoading] = useState(true), [requesting, setRequesting] = useState(false), [opening, setOpening] = useState(false);
  const [pollStopped, setPollStopped] = useState(false), [pollRun, setPollRun] = useState(0), [message, setMessage] = useState('');
  const listVersion = useRef(0);
  const version = useRef(0), mounted = useRef(true), action = useRef(false), selectedTask = useRef<string | null>(null), initialized = useRef(false);
  const [submissions] = useState(createReportSubmissions);
  const requestController = useRef<AbortController | null>(null);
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
      if (next.job.id !== id || next.report && (next.report.requested.from !== next.job.from || next.report.requested.to !== next.job.to)) throw Error('报表身份或期间不一致，请重新读取');
      if (next.report) showReport(next.job, next.report);
      else {
        setTask(next.job); selectedTask.current = id; setPollStopped(false);
        setFailure(next.job.status === 'failed' ? {kind: 'task', job: next.job, message: next.job.error || '获取未完成，请重试'} : null);
      }
      setReadFailure(null);
    } catch (e) {if (mounted.current && !signal?.aborted && v === version.current) setReadFailure({kind: 'read', id, message: (e as Error).message});}
    finally {if (mounted.current && v === version.current) setOpening(false);}
  }, [showReport]);
  const reloadList = useCallback(async (page = 1, signal?: AbortSignal) => {
    const generation = ++listVersion.current;
    const value = await reportApi<ReportList>('?page=' + page, {signal});
    if (!mounted.current || signal?.aborted || generation !== listVersion.current) return;
    setList(value);
    if (!initialized.current) {
      initialized.current = true; setRange(initialRange || presetRange('last', value.latestDate));
      const saved = initialId || (!initialRange ? sessionStorage.getItem('fomo:report-id') : null);
      const pending = !initialRange && !initialId ? value.jobs.find(pendingJob) : null;
      if (pending) {setTask(pending); selectedTask.current = pending.id;}
      if (saved) await openReport(saved, signal);
      else if (!initialRange) {const latest = value.jobs.find(j => j.status === 'ready'); if (latest) await openReport(latest.id, signal);}
      const savedMode = sessionStorage.getItem('fomo:report-mode'); if (savedMode === 'details') setMode('details');
    }
  }, [openReport]);
  useEffect(() => {
    mounted.current = true; const controller = new AbortController();
    void reloadList(1, controller.signal).catch(e => {if (!controller.signal.aborted) setReadFailure({kind: 'list', message: e.message});}).finally(() => {if (!controller.signal.aborted) setLoading(false);});
    return () => {mounted.current = false; version.current++; controller.abort(); requestController.current?.abort();};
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
        if (next.job.id !== id || next.job.from !== job.from || next.job.to !== job.to || next.report && (next.report.requested.from !== job.from || next.report.requested.to !== job.to)) throw Error('报表身份或期间不一致');
        setTask(next.job);
        if (next.report) {
          if (selectedTask.current === id) {version.current++; setOpening(false); showReport(next.job, next.report);}
          else setMessage('新报表已获取，可在历史报表中打开');
          void reloadList().catch(() => {}); return;
        }
        if (next.job.status === 'failed') {setFailure({kind: 'task', job: next.job, message: next.job.error || '获取未完成，请重试'}); return;}
        remainingMs -= delay + performance.now() - started;
        if (remainingMs <= 0) {setPollStopped(true); return;}
        job = next.job;
      }
    };
    void watch(task).catch(e => {if (!controller.signal.aborted) {setFailure({kind: 'task', job: task, message: (e as Error).message}); setPollStopped(true);}});
    return () => controller.abort();
    // The job id remains stable while its stage changes.
  }, [task?.id, pollRun, reloadList, showReport]);
  async function request(refresh = false, explicit?: ReportRequest) {
    if (!list || action.current) return;
    const submitted = explicit?.range ?? range;
    const invalid = rangeError(submitted.from, submitted.to, list.latestDate);
    if (invalid) {setFailure({kind: 'input', message: invalid}); return;}
    if (!list.configured) {onSettings(); return;}
    const frozen = submissions.start(submitted, refresh, explicit);
    const selection = ++version.current, controller = new AbortController(); requestController.current = controller;
    setOpening(false); action.current = true; setRequesting(true); setFailure(null); setMessage('');
    try {
      const job = await reportApi<PublicReportJob>('', {method: 'POST', signal: controller.signal, headers: {'Content-Type': 'application/json', 'Idempotency-Key': frozen.key}, body: JSON.stringify({...frozen.range, refresh: frozen.refresh})});
      if (!mounted.current || controller.signal.aborted) return;
      if (job.from !== submitted.from || job.to !== submitted.to) throw Error('返回的任务期间不一致，请重新核查');
      submissions.acknowledge(frozen);
      if (selection === version.current) {
        setTask(job); setPollStopped(false); setPollRun(v => v + 1);
        selectedTask.current = job.id;
        if (job.status === 'ready' && current?.job.id !== job.id) await openReport(job.id);
        if (job.status === 'failed') setFailure({kind: 'task', job, message: job.error || '获取未完成，请重试'});
      }
    } catch (e) {if (mounted.current && !controller.signal.aborted && selection === version.current) setFailure({kind: 'request', request: frozen, message: (e as Error).message});}
    finally {action.current = false; if (mounted.current) setRequesting(false);}
  }
  function resume() {setFailure(null); setPollStopped(false); setPollRun(v => v + 1);}
  async function retry(failure: ReportFailure) {
    const frozen = retryReportRequest(failure);
    if (frozen) {await request(frozen.refresh, frozen); return;}
    if (failure.kind === 'read') {await openReport(failure.id); return;}
    if (failure.kind === 'task') {resume(); return;}
    if (failure.kind === 'download') {
      const original = failure; setReadFailure(null);
      try {await downloadReport(original.hash);} catch (e) {if (mounted.current) setReadFailure({...original, message: (e as Error).message});}
      return;
    }
    if (failure.kind === 'list') {
      setLoading(true); setReadFailure(null);
      try {await reloadList();} catch (e) {if (mounted.current) setReadFailure({kind: 'list', message: (e as Error).message});}
      finally {if (mounted.current) setLoading(false);}
    }
  }
  const changeMode = (value: string) => {setMode(value); sessionStorage.setItem('fomo:report-mode', value);};
  const report = current?.report;
  const compact = phone && !!report;
  const dateControls = <ReportDateRange value={range} onChange={setRange} latest={list?.latestDate || ''} busy={requesting || !!task && pendingJob(task)} onSubmit={() => void request()} initialPreset={initialRange ? 'custom' : 'last'}/>;
  const connectionNotice = list && !list.configured && <div className="report-notice"><span>尚未配置报表连接，已保存的报表仍可查看。</span><Button onClick={onSettings}>配置报表连接</Button></div>;
  const refreshButton = <Button variant="ghost" size="small" disabled={requesting || !!task && pendingJob(task)} onClick={() => void request(true)}>重新获取所选期间</Button>;
  return <div className="reports-page">
    {compact ? <details key={current!.readerId} className="report-request">
      <summary><CalendarDays size={18}/>选择其他期间<ChevronDown size={16}/></summary>
      {dateControls}
      {connectionNotice || refreshButton}
    </details> : dateControls}
    {[failure, readFailure].map(issue => issue && <div key={issue.kind} className="report-notice error" role="alert"><AlertCircle size={17}/><span>{issue.message}</span>{issue.kind !== 'input' && <Button variant="ghost" size="small" disabled={requesting} onClick={() => void retry(issue)}>{reportRetryLabel(issue)}</Button>}</div>)}
    {!compact && connectionNotice}
    {task && pendingJob(task) && <div className="report-progress" role="status"><RefreshCw size={17} className="spin"/><span>{date(task.from)} — {date(task.to)} · {task.stage}</span>{pollStopped ? <Button onClick={resume}>继续检查</Button> : <small>可以离开，返回后继续查看</small>}</div>}
    {message && <p role="status" className="report-notice">{message}</p>}
    {(loading || opening) && !report ? <div className="report-empty" role="status"><RefreshCw size={24} className="spin"/><p>正在读取报表…</p></div> : report && current ? <>
      <ReportContent current={current} mode={mode} onMode={changeMode} onGroup={setGroup} onHistory={() => setHistory(true)} onError={message => setReadFailure({kind: 'download', hash: current.report.hash, message})}/>
    </> : <div className="report-empty"><FileText size={42}/><h2>选择时间，获取你的报表</h2><p>获取后，可查看期间表现和详细记录</p>{!!list?.jobs.length && <Button onClick={() => {setHistory(true);}}>查看历史报表</Button>}</div>}
    <ReportHistory open={history} onClose={() => setHistory(false)} onOpen={id => {selectedTask.current = null; void openReport(id);}} onRange={value => {version.current++; selectedTask.current = null; setCurrent(null); setTask(null); setRange(value); setMessage('已选择该期间，点击获取报表。');}} current={report?.requested}/>
    {report && <div className="report-bottom"><span><Clock3 size={13}/> 获取于 {new Date(current!.job.updatedAt).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai'})} · 北京时间</span>{!compact && refreshButton}</div>}
  </div>;
}
