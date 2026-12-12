import {useEffect, useState} from 'react';
import {Dialog} from '@base-ui/react/dialog';
import {FileText, X} from 'lucide-react';
import type {ReportRange} from '@backend/reports';
import {Button, Pagination} from '../shared/controls';
import {date} from '../shared/ui';
import {reportApi, reportTitle, type ReportList} from './api';

export function ReportHistory({open, onClose, onOpen, onRange, current}: {open: boolean; onClose: () => void; onOpen: (id: string) => void; onRange: (range: ReportRange) => void; current?: ReportRange}) {
  const [list, setList] = useState<ReportList | null>(null), [page, setPage] = useState(1), [error, setError] = useState(''), [retry, setRetry] = useState(0), [loading, setLoading] = useState(false);
  useEffect(() => {if (open) setPage(1);}, [open]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController(); setLoading(true); setError(''); setList(null);
    void reportApi<ReportList>('?page=' + page, {signal: controller.signal}).then(value => {if (!controller.signal.aborted) setList(value);})
      .catch(e => {if (!controller.signal.aborted) setError(e.message);}).finally(() => {if (!controller.signal.aborted) setLoading(false);});
    return () => controller.abort();
  }, [open, page, retry]);
  return <Dialog.Root open={open} onOpenChange={value => {if (!value) onClose();}}><Dialog.Portal><Dialog.Backdrop className="report-drawer-backdrop"/><Dialog.Popup aria-modal="true" className="report-history">
    <div className="report-detail-title"><Dialog.Title>历史报表</Dialog.Title><Dialog.Close render={<Button size="icon" variant="ghost" aria-label="关闭历史报表"/>}><X size={20}/></Dialog.Close></div><Dialog.Description>选择已获取的报表继续阅读</Dialog.Description>
    {loading && <p role="status">正在读取历史报表…</p>}
    {error && <p role="alert">{error}<Button onClick={() => setRetry(v => v + 1)}>重试</Button></p>}
    <div className="report-history-list">{list?.jobs.map(job => <div key={job.id}><Button variant="bare" className="report-history-open" onClick={() => {onClose(); onOpen(job.id);}}><FileText size={20}/><span><strong>{reportTitle(job)}</strong><small>{date(job.from)} — {date(job.to)}</small><small>{new Date(job.createdAt).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai'})} · {job.status === 'ready' ? '可查看' : job.status === 'failed' ? '获取失败' : job.stage}</small></span></Button>
      <Button size="small" onClick={() => {onClose(); onRange({from: job.from, to: job.to});}}>选用期间</Button>
    </div>)}</div>
    {list && !list.jobs.length && <p>暂无历史报表</p>}<Pagination page={page} total={list?.total || 0} pageSize={20} onPageChange={setPage} label="历史报表分页"/>
    {current && <Button onClick={() => {onClose(); onRange(current);}}>使用当前报表期间</Button>}
  </Dialog.Popup></Dialog.Portal></Dialog.Root>;
}
