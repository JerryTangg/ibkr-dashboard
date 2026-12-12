import {Tabs} from '@base-ui/react/tabs';
import {Download, History} from 'lucide-react';
import type {ReportMetadata} from '@backend/reports';
import type {PublicReportJob} from '@backend/reports-store';
import {Button} from '../shared/controls';
import {date} from '../shared/ui';
import {reportTitle} from './api';
import {ReportOverview} from './overview';
import {ReportReader, downloadReport} from './reader';
import type {ChartOptions} from './chart-entry';

export type OpenReport = {job: PublicReportJob; report: ReportMetadata; readerId: string; group: string};
export function ReportContent({current, mode, onMode, onGroup, onHistory, onError, chart}: {
  current: OpenReport; mode: string; onMode: (mode: string) => void; onGroup: (group: string) => void; onHistory: () => void; onError: (message: string) => void; chart?: ChartOptions;
}) {
  const {report} = current;
  return <>
    <div className="report-identity"><div><h2>{chart ? '本期报表' : reportTitle(current.job)}</h2><p>{date(report.requested.from)} — {date(report.requested.to)} <span className="report-ready">· 可查看</span></p>
      {report.coverage && (report.coverage.from !== report.requested.from || report.coverage.to !== report.requested.to) && <small>实际日报 {date(report.coverage.from)} — {date(report.coverage.to)}</small>}</div>
      <div><Button onClick={onHistory}><History size={16}/>历史报表</Button><Button onClick={() => {void downloadReport(report.hash).catch(e => onError(e.message));}}><Download size={16}/>下载原始报表</Button></div>
    </div>
    {report.issues.map(issue => <p role="status" className="report-notice" key={issue}>{issue}</p>)}
    <Tabs.Root value={mode} onValueChange={onMode}><Tabs.List className="report-main-tabs" aria-label="报表内容视图"><Tabs.Tab value="overview">图表概览</Tabs.Tab><Tabs.Tab value="details">报表明细</Tabs.Tab></Tabs.List>
      <Tabs.Panel value="overview"><ReportOverview key={current.readerId} report={report} initialMethod={chart?.method} initialMetric={chart?.metric} onIncome={group => {onGroup(group); onMode('details');}}/></Tabs.Panel>
      <Tabs.Panel value="details"><ReportReader key={current.readerId} id={current.readerId} report={report} initialGroup={current.group} onGroupClear={() => onGroup('')}/></Tabs.Panel>
    </Tabs.Root>
  </>;
}
