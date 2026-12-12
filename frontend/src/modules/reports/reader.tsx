import {useEffect, useState} from 'react';
import {Dialog} from '@base-ui/react/dialog';
import {ChevronRight, Download, X} from 'lucide-react';
import type {ReportMetadata, ReportRow, ReportSection, ReportRowsPage} from '@backend/reports';
import {Button, Pagination, SearchField, SegmentedControl} from '../shared/controls';
import {FilterSelect} from '../shared/filter-select';
import {date, money, quantity} from '../shared/ui';
import {apiFetch} from '../access/transport';
import {getRows} from './api';

export const sectionLabels: Record<ReportSection, string> = {summary: '账户摘要', positions: '期末持仓', trades: '交易记录', cash: '现金与流水', income: '股息利息与费用', other: '其他'};
const labels: Record<string, string> = {tradeID: '成交编号', transactionID: '流水编号', tradeDate: '成交日期', reportDate: '报表日期', dateTime: '记录时间', settleDateTarget: '结算日期', settleDate: '结算日期', symbol: '代码', description: '说明', currency: '币种', quantity: '数量', tradePrice: '成交价', proceeds: '成交金额', ibCommission: '佣金', ibCommissionCurrency: '佣金币种', netCash: '净现金变动', taxes: '税费', buySell: '买卖方向', assetCategory: '资产类别', multiplier: '合约乘数', expiry: '到期日', strike: '行权价', putCall: 'Put / Call', position: '持有数量', markPrice: '报表价格', costBasisPrice: '成本价', costBasisMoney: '报表成本', positionValue: '持仓市值', fifoPnlUnrealized: '报表持仓盈亏', fifoPnlRealized: '报表已实现盈亏', endingCash: '期末现金', startingCash: '期初现金', endingSettledCash: '已结算现金', amount: '金额', type: '类别', startingValue: '期初净资产', endingValue: '期末净资产', depositsWithdrawals: '净入金', twr: '当日 TWR', dividendAccruals: '应计股息', interestAccruals: '应计利息', total: '净资产', fxRateToBase: '折算汇率', grossAmount: '股息毛额', netAmount: '股息净额', tax: '预扣税', fee: '费用', transactionType: '交易类别', levelOfDetail: '明细级别'};
export const typeLabel = (v: string) => ({BUY: '买入', SELL: '卖出', Dividends: '股息', 'Withholding Tax': '预扣税', 'Broker Interest Received': '现金利息', 'Broker Interest Paid': '借款利息', 'Deposits/Withdrawals': '入出金', 'Other Fees': '其他费用', Commission: '交易佣金', Trade: '证券交易', ExchTrade: '证券交易', CashReportCurrency: '现金余额', 'FX trade': '换汇', 'Security trade': '证券交易', BookTrade: '交割记录'}[v] || v);
const n = (v?: string, digits = 2) => {try {return v != null && v !== '' ? money(v, digits) : '—';} catch {return v || '—';}};
const qty = (v?: string) => {try {return v ? quantity(v) : '—';} catch {return v || '—';}};
const val = (v: string) => /^\d{8}$/.test(v) ? date(v) : typeLabel(v);
const columns: Record<ReportSection, {label: string; value: (r: ReportRow) => string}[]> = {
  summary: [{label: '区段', value: r => r.sourceSection}, {label: '内容', value: r => Object.entries(r.fields).slice(0, 3).map(([k, v]) => `${labels[k] || k} ${val(v)}`).join(' · ')}],
  trades: [{label: '标的', value: r => r.symbol}, {label: '方向', value: r => typeLabel(r.fields.buySell || r.type)}, {label: '数量', value: r => qty(r.fields.quantity)}, {label: '成交价', value: r => n(r.fields.tradePrice, 4)}, {label: '金额', value: r => n(r.fields.proceeds)}, {label: '费用', value: r => n(r.fields.ibCommission) + (r.fields.ibCommissionCurrency ? ' ' + r.fields.ibCommissionCurrency : '')}],
  positions: [{label: '标的', value: r => r.symbol}, {label: '数量', value: r => qty(r.fields.position)}, {label: '报表价格', value: r => n(r.fields.markPrice, 4)}, {label: '成本价', value: r => n(r.fields.costBasisPrice, 4)}, {label: '市值', value: r => n(r.fields.positionValue)}, {label: '持仓盈亏', value: r => n(r.fields.fifoPnlUnrealized)}],
  cash: [{label: '类别', value: r => typeLabel(r.type)}, {label: '说明', value: r => r.fields.description || r.symbol || '现金余额'}, {label: '金额 / 余额', value: r => n(r.fields.amount ?? r.fields.endingCash)}, {label: '已结算', value: r => n(r.fields.endingSettledCash)}],
  income: [{label: '类别', value: r => typeLabel(r.type)}, {label: '标的 / 说明', value: r => r.symbol || r.fields.description || '—'}, {label: '金额', value: r => n(r.fields.amount ?? r.fields.netAmount)}],
  other: [{label: '区段', value: r => r.sourceSection}, {label: '标的 / 内容', value: r => r.symbol || Object.entries(r.fields).slice(0, 2).map(([k, v]) => `${k}: ${v}`).join(' · ')}],
};
export async function downloadReport(hash: string) {
  const response = await apiFetch('/api/v1/sources/' + hash, {signal: AbortSignal.timeout(30000)});
  if (!response.ok) throw Error('原始报表暂时无法下载');
  const blob = await response.blob(), url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = `IBKR-${hash.slice(0, 12)}.xml`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function ReportReader({id, report, initialGroup, onGroupClear}: {id: string; report: ReportMetadata; initialGroup: string; onGroupClear: () => void}) {
  const [section, setSection] = useState<ReportSection>(initialGroup ? 'income' : 'trades'), [q, setQ] = useState(''), [currency, setCurrency] = useState(''), [type, setType] = useState(''), [page, setPage] = useState(1);
  const [result, setResult] = useState<ReportRowsPage | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(true), [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<ReportRow | null>(null), [sourceOpen, setSourceOpen] = useState(false), [downloadError, setDownloadError] = useState('');
  useEffect(() => {if (initialGroup) {setSection('income'); setPage(1); setQ(''); setType(''); setCurrency('');}}, [initialGroup]);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(''); setResult(null);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({section, page: String(page), q, currency, type, group: section === 'income' ? initialGroup : ''});
      getRows(id, params, controller.signal).then(value => {if (!controller.signal.aborted) setResult(value);}).catch(e => {if (!controller.signal.aborted) setError(e.message);}).finally(() => {if (!controller.signal.aborted) setLoading(false);});
    }, q ? 200 : 0);
    return () => {clearTimeout(timer); controller.abort();};
  }, [id, section, q, currency, type, page, retry, initialGroup]);
  const edit = (fn: () => void) => {fn(); setPage(1);};
  const tableColumns = columns[section];
  return <div className="report-reader">
    <div className="report-categories"><SegmentedControl label="报表分类" value={section} onValueChange={v => {edit(() => {setSection(v); setQ(''); setCurrency(''); setType('');}); onGroupClear(); setSelected(null);}} options={report.sections.map(s => ({value: s.id, label: sectionLabels[s.id]}))}/></div>
    <div className="report-reader-tools"><h2>{sectionLabels[section]} <small>{result?.total === undefined ? '' : `${result.total} 条`}</small></h2><div>
      <SearchField label="报表记录搜索" placeholder="搜索代码或内容" value={q} onValueChange={v => edit(() => setQ(v))}/>
      <FilterSelect label="记录类别" ariaLabel="记录类别" value={type} onValueChange={v => edit(() => setType(v))} options={[{value: '', label: '全部类别'}, ...(result?.types || (type ? [type] : [])).map(v => ({value: v, label: typeLabel(v)}))]}/>
      <FilterSelect label="报表币种" ariaLabel="报表币种" value={currency} onValueChange={v => edit(() => setCurrency(v))} options={[{value: '', label: '全部币种'}, ...(result?.currencies || (currency ? [currency] : [])).map(v => ({value: v, label: v}))]}/>
    </div></div>
    {(q || currency || type || initialGroup) && <div className="report-filter-note">已应用筛选 {initialGroup && ({dividend: '股息', interest: '利息', fee: '佣金与费用', tax: '预扣税'}[initialGroup])}<Button variant="ghost" size="small" onClick={() => {edit(() => {setQ(''); setCurrency(''); setType('');}); onGroupClear();}}>清除筛选</Button></div>}
    {error && <div role="alert" className="report-notice">{error}<Button onClick={() => setRetry(v => v + 1)}>重试</Button></div>}
    {loading ? <p role="status" className="report-table-state">正在读取明细…</p> : result && !result.available ? <p className="report-table-state">原始报表未提供此分类，请检查查询模板。</p> : result && !result.rows.length ? <p className="report-table-state">{q || currency || type || initialGroup ? '没有符合筛选条件的记录' : '本期间没有此类记录'}</p> : result && <>
      <div className="report-table-scroll"><table><thead><tr><th>日期</th>{tableColumns.map(c => <th key={c.label}>{c.label}</th>)}<th>币种</th><th><span className="sr-only">详情</span></th></tr></thead><tbody>
        {result.rows.map(row => <tr key={row.id} className={selected?.id === row.id ? 'selected' : ''}><td><Button variant="bare" className="report-row-open" aria-label={`查看 ${date(row.date)} ${row.symbol || typeLabel(row.type)} 明细`} onClick={() => {setSelected(row); setSourceOpen(false);}}>{date(row.date)}</Button></td>
          {tableColumns.map(c => <td key={c.label}>{c.value(row)}</td>)}<td>{row.currency || '—'}</td><td><Button variant="ghost" size="icon" aria-label={`展开记录 ${row.id}`} onClick={() => {setSelected(row); setSourceOpen(false);}}><ChevronRight size={15}/></Button></td></tr>)}
      </tbody></table></div><Pagination page={page} total={result.total} pageSize={20} onPageChange={setPage} label="报表明细分页"/>
    </>}
    <Dialog.Root open={selected !== null} onOpenChange={v => {if (!v) setSelected(null);}}>
      <Dialog.Portal><Dialog.Backdrop className="report-drawer-backdrop report-detail-backdrop"/><Dialog.Popup aria-modal="true" className="report-detail">
        <div className="report-detail-title"><Dialog.Title>{selected ? sectionLabels[selected.section] + '详情' : '记录详情'}</Dialog.Title><Dialog.Close render={<Button variant="ghost" size="icon" aria-label="关闭记录详情"/>}><X size={20}/></Dialog.Close></div>
        {selected && <><h3>{selected.symbol || typeLabel(selected.type)}</h3><Dialog.Description>{date(selected.date)} · {selected.currency} · 报表记录</Dialog.Description>
          <dl>{Object.entries(selected.fields).filter(([k]) => selected.section === 'trades' ? ['tradeDate','buySell','quantity','tradePrice','proceeds','ibCommission','netCash','settleDateTarget','multiplier','expiry'].includes(k) : !['conid','underlyingConid','levelOfDetail','symbol','currency'].includes(k)).map(([k, v]) => <div key={k}><dt>{labels[k] || k}</dt><dd>{['tradePrice','proceeds','ibCommission','netCash','amount','endingCash','positionValue','costBasisMoney','fifoPnlUnrealized'].includes(k) ? n(v) + ' ' + (k === 'ibCommission' ? selected.fields.ibCommissionCurrency || selected.currency : selected.currency) : val(v)}</dd></div>)}</dl>
          <div className="report-record-source"><strong>来源报表</strong><p>{date(report.requested.from)} — {date(report.requested.to)}</p><p>{selected.sourceSection} · 区段 {selected.statement}</p>
            <Button variant="ghost" onClick={() => setSourceOpen(v => !v)}>查看来源记录</Button>{sourceOpen && <pre>{JSON.stringify(selected.fields, null, 2)}</pre>}
            <Button variant="ghost" onClick={() => {setDownloadError(''); void downloadReport(report.hash).catch(e => setDownloadError(e.message));}}><Download size={15}/>下载原始报表</Button>{downloadError && <p role="alert">{downloadError}</p>}
          </div></>}
      </Dialog.Popup></Dialog.Portal>
    </Dialog.Root>
  </div>;
}
