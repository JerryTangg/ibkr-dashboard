import {useEffect, useRef, useState} from 'react';
import {AlertCircle, ArrowLeft, Clock3, FileText, RefreshCw} from 'lucide-react';
import type {ReportRange} from '@backend/reports';
import {useRouter} from '../../navigation';
import {Button} from '../shared/controls';
import {date} from '../shared/ui';
import {pendingJob} from './api';
import {chartReportHref, chartReturnHref, reportSettingsHref, type ChartReportEntry} from './chart-entry';
import {ReportContent} from './content';
import {ReportDateRange} from './date-range';
import {ReportHistory} from './history';
import {rangeError} from './dates';
import {createPeriodSession, initialPeriodState} from './period-session';

export function PeriodReports({entry}: {entry: ChartReportEntry}) {
  const [state, setState] = useState(initialPeriodState), [mode, setMode] = useState('overview'), [group, setGroup] = useState(''), [history, setHistory] = useState(false), [error, setError] = useState('');
  const session = useRef<ReturnType<typeof createPeriodSession> | null>(null), heading = useRef<HTMLButtonElement>(null);
  const router = useRouter(), signature = chartReportHref(entry);
  useEffect(() => {
    const value = createPeriodSession(entry, setState); session.current = value;
    heading.current?.focus({preventScroll: true}); void value.lookup();
    return () => {value.stop(); session.current = null;};
  }, [signature]);
  const chooseRange = (range: ReportRange) => router.push('/reports?' + new URLSearchParams({from: range.from, to: range.to}));
  const settings = () => router.push(reportSettingsHref(entry));
  const current = state.current?.report ? {job: state.current.job, report: state.current.report, readerId: state.current.job.id, group} : null;
  const pending = !!state.task && pendingJob(state.task), busy = state.loading || state.requesting || state.verifying || pending;
  const invalid = state.lookup ? rangeError(entry.from, entry.to, state.lookup.latestDate) : '';
  const problem = state.error || error;
  const fetchReport = (refresh = false) => {setError(''); if (!state.lookup?.configured) settings(); else void session.current?.request(refresh);};
  const retry = () => {setError(''); if (pending) session.current?.continue(); else void session.current?.lookup();};
  return <div className="reports-page period-reports">
    <div className="period-report-navigation"><Button ref={heading} variant="ghost" onClick={() => router.push(chartReturnHref(entry))}><ArrowLeft size={15}/>返回走势图</Button><Button variant="ghost" onClick={() => chooseRange(entry)}>选择其他期间</Button></div>
    {!current && <>
      <p className="period-report-dates">本期报表 · {date(entry.from)} — {date(entry.to)}</p>
      {state.lookup && !state.loading && <ReportDateRange value={entry} onChange={chooseRange} latest={state.lookup.latestDate} busy={busy} onSubmit={() => fetchReport()} initialPreset="custom"/>}
    </>}
    {problem && <div className="report-notice error" role="alert"><AlertCircle size={17}/><span>{problem}</span>{state.error && <Button onClick={retry}>重试</Button>}</div>}
    {state.lookup && !state.lookup.configured && <div className="report-notice"><span>尚未配置报表连接，已保存的报表仍可查看。</span><Button onClick={settings}>配置报表连接</Button></div>}
    {!current && invalid && <p className="report-notice" role="status">{invalid}。保留原日期，可选择其他期间或返回走势图。</p>}
    {pending && <div className="report-progress" role="status"><RefreshCw size={17} className="spin"/><span>{date(state.task!.from)} — {date(state.task!.to)} · {state.task!.stage}</span>{state.stopped ? <Button onClick={() => session.current?.continue()}>继续检查</Button> : <small>可以离开，返回后继续查看</small>}</div>}
    {state.verifying && current && <p className="report-notice" role="status">正在核对新报表的来源…</p>}
    {state.loading || state.verifying && !current ? <div className="report-empty" role="status"><RefreshCw size={24} className="spin"/><p>{state.verifying ? '正在核对报表来源…' : '正在查找本期报表…'}</p></div> : current ? <>
      <ReportContent current={current} mode={mode} onMode={setMode} onGroup={setGroup} onHistory={() => setHistory(true)} onError={setError} chart={entry}/>
      <div className="report-bottom"><span><Clock3 size={13}/> 获取于 {new Date(current.job.updatedAt).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai'})} · 北京时间</span><Button variant="ghost" size="small" disabled={busy} onClick={() => fetchReport(true)}>重新获取本期报表</Button></div>
    </> : <div className="report-empty"><FileText size={42}/><h2>{problem && !state.lookup ? '本期报表查找未完成' : pending ? '本期报表正在获取' : state.lookup?.status === 'unreadable' ? '本期归档暂不可读取' : state.lookup?.status === 'source-mismatch' || state.lookup?.status === 'scope-unconfirmed' ? '请核对报表来源' : state.error && state.task?.status === 'ready' ? '本期报表待核对' : state.task?.status === 'failed' ? '本期报表获取未完成' : '本期报表尚未获取'}</h2>
      <p>{!state.lookup || state.error && state.task?.status === 'ready' ? '请重试查找，或从历史报表中继续阅读。' : state.lookup.status === 'source-mismatch' || state.lookup.status === 'scope-unconfirmed' ? '无法确认当前账户与来源范围，可显式打开历史报表或检查报表连接。' : state.lookup.status === 'unreadable' ? '已有同期记录，但归档读取未完成，请重试或从历史选择。' : pending ? '正在跟踪已有任务，无需重复获取。' : '确认以上日期后，点击「获取报表」。'}</p>
      {state.lookup?.status === 'source-mismatch' && <Button onClick={settings}>检查报表连接</Button>}
      {state.lookup?.status === 'unreadable' && <Button onClick={() => void session.current?.lookup()}>重试查找</Button>}
      <Button onClick={() => setHistory(true)}>查看历史报表</Button>
    </div>}
    <ReportHistory open={history} onClose={() => setHistory(false)} onOpen={id => router.push('/reports?report=' + encodeURIComponent(id))} onRange={chooseRange} current={current?.report.requested}/>
  </div>;
}
