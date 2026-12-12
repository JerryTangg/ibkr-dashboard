import DecimalJs from 'decimal.js';
import {externalNetFlow, flowMatches, FlowError, isKnownCashType} from './external-flow';
import {XMLParser, XMLValidator} from 'fast-xml-parser';
import {AccountingError, type Row, type Day} from './accounting';
import {sha256} from './storage/hash';
import {calendarDay, dateAt} from './performance-dates';
import {summarizePerformance} from './performance';
import {validateDailyRows, dailyTwr, sourceDate, effectiveFxDate} from './daily-validation';

const D = DecimalJs.clone({precision: 40, rounding: DecimalJs.ROUND_HALF_EVEN});
export const REPORT_VIEW_VERSION = 6;
export type ReportRange = {from: string; to: string};
export const REPORT_SECTIONS = ['summary', 'positions', 'trades', 'cash', 'income', 'other'] as const;
export type ReportSection = typeof REPORT_SECTIONS[number];
export type ReportRow = {id: string; section: ReportSection; date: string; type: string; symbol: string; currency: string; fields: Row; sourceSection: string; statement: number};
export type ReportPoint = {date: string; nav: string | null; twr: string | null; mwr: string | null};
export type ReportOverview = {currency: string; opening: string | null; openingDate?: string; openingBasis?: 'previous-valuation' | 'previous-calendar-day'; ending: string | null; profit: string | null; netFlow: string | null;
  twr: string | null; mwr: string | null; points: ReportPoint[]; issue: string | null; issueCode?: string | null;
  valuations?: {date: string; opening: string; nav: string; netFlow: string; dailyTwr: string}[];
  income: {key: string; label: string; amount: string | null; issue: string | null}[]};
export type ReadableReport = {version: typeof REPORT_VIEW_VERSION; hash: string; requested: ReportRange; coverage: ReportRange | null; account: string; currency: string;
  issues: string[]; issueCodes?:string[]; sections: {id: ReportSection; available: boolean; count: number}[]; rows: ReportRow[]; overview: ReportOverview};
export type ReportMetadata = Omit<ReadableReport, 'rows'>;
const list = <T>(value: T | T[] | undefined): T[] => value === undefined || value === null || value === '' ? [] : Array.isArray(value) ? value : [value];
const fields = (node: unknown): Row => Object.fromEntries(Object.entries((node && typeof node === 'object' ? node : {}) as Record<string, unknown>)
  .filter(([k, v]) => typeof v === 'string' && !/account|token|queryid/i.test(k))) as Row;
const num = (v: unknown): string | null => {try {return typeof v === 'string' && v.trim() !== '' && new D(v).isFinite() ? new D(v).toFixed() : null;} catch {return null;}};
const amount = (v: unknown) => {const n = num(v); if (n === null) throw Error('报表缺少有效金额'); return new D(n);};
export function validateReportRange(input: unknown, latest: string): ReportRange {
  const r = input as ReportRange;
  try {
    if (!r || typeof r.from !== 'string' || typeof r.to !== 'string') throw Error();
    const span = calendarDay(r.to) - calendarDay(r.from) + 1;
    if (span < 1 || span > 365 || r.to > latest) throw Error();
  } catch {throw new AccountingError('INVALID_REPORT_RANGE', '请选择有效日期，单次最多 365 天，截止日不能晚于可请求日期');}
  return {from: r.from, to: r.to};
}
function safeXml(text: string, byteLength: number) {
  if (byteLength > 20 * 1024 * 1024) throw new AccountingError('REPORT_TOO_LARGE', '报表超过 20 MB，请缩短期间');
  if (/<!\s*(DOCTYPE|ENTITY)|<\s*(?:\w+:)?include\b/i.test(text)) throw new AccountingError('UNSAFE_XML', '报表包含不支持的外部引用');
  let depth = 0, count = 0;
  for (const tag of text.matchAll(/<\/?[A-Za-z_][^>]*>/g)) {
    if (++count > 400000) throw new AccountingError('XML_TOO_COMPLEX', '报表过于复杂，请缩短期间');
    if (tag[0].startsWith('</')) depth--; else if (!tag[0].endsWith('/>')) depth++;
    if (depth > 24) throw new AccountingError('XML_TOO_DEEP', '报表嵌套过深');
  }
  if (XMLValidator.validate(text) !== true || !/^\s*(?:<\?xml[^>]*>\s*)?<FlexQueryResponse[\s>]/.test(text)) throw new AccountingError('INVALID_REPORT_XML', '未收到有效的 Flex XML 报表');
}
// Internal identity only. Masked account suffixes cannot authorize auto-selection.
export async function reportAccountHash(text: string): Promise<string> {
  safeXml(text, new TextEncoder().encode(text).byteLength);
  const root = new XMLParser({ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false}).parse(text).FlexQueryResponse;
  const statements = list<Record<string, any>>(root?.FlexStatements?.FlexStatement);
  const accounts = new Set(statements.map(s => String(s.accountId || '')));
  if (!statements.length || accounts.size !== 1 || accounts.has('')) throw new AccountingError('REPORT_ACCOUNT_SCOPE', '无法确认报表账户归属');
  return sha256(new TextEncoder().encode([...accounts][0]));
}
const config: Record<string, {section: ReportSection; tag?: string}> = {
  AccountInformation: {section: 'summary'}, ChangeInNAV: {section: 'summary'}, EquitySummaryInBase: {section: 'summary', tag: 'EquitySummaryByReportDateInBase'},
  OpenPositions: {section: 'positions', tag: 'OpenPosition'}, Trades: {section: 'trades', tag: 'Trade'}, CashReport: {section: 'cash', tag: 'CashReportCurrency'},
  CashTransactions: {section: 'cash', tag: 'CashTransaction'}, OpenDividendAccruals: {section: 'income', tag: 'OpenDividendAccrual'},
};
const incomeTypes = /Dividend|Interest|Tax|Fee|Payment In Lieu/i;
// Independent read model: accepts lawful interval statements without requiring
// empty opening lots. It never calls replay(), createJob() or publishes a ledger.
export async function readReportXml(text: string, requested: ReportRange): Promise<ReadableReport> {
  const bytes = new TextEncoder().encode(text);
  safeXml(text, bytes.byteLength);
  const hash = await sha256(bytes);
  const parser = new XMLParser({ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false});
  const root = parser.parse(text).FlexQueryResponse;
  const statements = list<Record<string, any>>(root?.FlexStatements?.FlexStatement);
  if (!statements.length) throw new AccountingError('EMPTY_REPORT', '报表中没有账户区段');
  const accounts = new Set(statements.map(s => String(s.accountId || '')));
  if (accounts.size !== 1 || accounts.has('')) throw new AccountingError('REPORT_ACCOUNT_SCOPE', '首版仅支持一份单账户报表');
  const currencies = new Set(statements.map(s => String(s.AccountInformation?.currency || '')));
  const currency = currencies.size === 1 ? [...currencies][0] : '';
  const issues: string[] = [], issueCodes:string[]=[], rows: ReportRow[] = [], available = new Set<ReportSection>();
  const dates: ReportRange[] = [], daily: Record<string, any>[] = [], seen = new Map<string, Row>();
  const balanceDate = statements.reduce<string>((last, s) => s.toDate <= requested.to && s.toDate > last ? s.toDate : last, '');
  let duplicateConflict = false;
  for (const [index, s] of statements.entries()) {
    try {calendarDay(s.fromDate); calendarDay(s.toDate); if (s.fromDate > s.toDate) throw Error();}
    catch {throw new AccountingError('REPORT_DATE', '报表日期无效，原文件已保留');}
    dates.push({from: s.fromDate, to: s.toDate});
    try {validateDailyRows(s, s.toDate);} catch (error) {
      if (!(error instanceof AccountingError)) throw error;
      issues.push(error.code + ': ' + error.message);
      issueCodes.push(error.code);
    }
    if (s.fromDate < requested.from && s.fromDate !== s.toDate || s.toDate > requested.to && s.fromDate !== s.toDate) issues.push('返回报表超出所选期间，请按实际报表日期核查');
    if (s.fromDate === s.toDate && s.toDate >= requested.from && s.toDate <= requested.to) daily.push(s);
    for (const [sectionName, node] of Object.entries(s)) {
      const c = config[sectionName], section = c?.section || 'other';
      if (c && sectionName in s) available.add(section);
      if (!node || typeof node !== 'object') continue;
      available.add(section);
      if ((sectionName === 'OpenPositions' || sectionName === 'CashReport') && s.toDate !== balanceDate) continue;
      const add = (raw: unknown, tag: string) => {
        const f = fields(raw); if (!Object.keys(f).length) return;
        try {for (const key of ['reportDate', 'tradeDate', 'settleDate', 'settleDateTarget']) if (f[key]) calendarDay(f[key]);if(f.date)sourceDate(f.date);if(f.dateTime)sourceDate(f.dateTime);}
        catch {throw new AccountingError('REPORT_DATE', '报表记录日期无效，原文件已保留');}
        const kind = sectionName === 'Trades' ? f.buySell || f.transactionType || tag : f.type || f.transactionType || tag;
        const target = sectionName === 'CashTransactions' && incomeTypes.test(kind) ? 'income' : section;
        available.add(target);
        if (sectionName === 'OpenPositions' && f.levelOfDetail && f.levelOfDetail !== 'SUMMARY') return;
        if (sectionName === 'Trades' && f.levelOfDetail && f.levelOfDetail !== 'EXECUTION') return;
        if (sectionName === 'CashReport' && f.currency === 'BASE_SUMMARY') return;
        const date = (f.reportDate || f.tradeDate || f.date || f.dateTime?.slice(0, 8) || s.toDate).replaceAll('-', '').slice(0, 8);
        if (sectionName === 'Trades' || sectionName === 'CashTransactions') {
          if (date < requested.from || date > requested.to) return;
          const identity = f.tradeID || f.transactionID;
          if (identity) {
            const key = sectionName + ':' + identity + ':' + (f.levelOfDetail || '');
            const prior = seen.get(key);
            if (prior) {
              const keys = Object.keys(f);
              if (keys.length === Object.keys(prior).length && keys.every(k => f[k] === prior[k])) return;
              duplicateConflict = true;
            }
            seen.set(key, f);
          }
        }
        if (date < requested.from || date > requested.to) return;
        const rowCurrency = sectionName === 'CashTransactions' ? (f.currency || '').trim() : f.currency || currency;
        rows.push({id: 'r' + rows.length, section: target, date, type: kind, symbol: f.symbol || f.underlyingSymbol || '', currency: rowCurrency,
          fields: f, sourceSection: sectionName, statement: index + 1});
      };
      if (c?.tag) list((node as any)[c.tag]).forEach(v => add(v, c.tag!));
      else if (c) add(node, sectionName);
      else for (const [tag, children] of Object.entries(node)) list(children).forEach(v => add(v, sectionName + '/' + tag));
    }
  }
  // An empty but returned section is distinguishable from an omitted section.
  if (statements.every(s => 'CashTransactions' in s)) available.add('income');
  for (const section of ['AccountInformation','CashReport','OpenPositions','Trades','CashTransactions','EquitySummaryInBase','ChangeInNAV']) {
    if (statements.some(s => !(section in s))) issues.push(`报表未完整提供 ${section} 区段`);
  }
  if (duplicateConflict) issues.push('相同记录标识存在冲突，相关计算暂不可用');
  const coverage = {from: dates.map(d => d.from).sort()[0], to: dates.map(d => d.to).sort().at(-1)!};
  if (coverage.from > requested.from || coverage.to < requested.to) {
    const uncovered = [];
    for (let day = calendarDay(requested.from); day <= calendarDay(requested.to); day++) {
      const d = dateAt(day), weekday = new Date(day * 86400000).getUTCDay();
      if (weekday !== 0 && weekday !== 6 && (d < coverage.from || d > coverage.to)) uncovered.push(d);
    }
    if (uncovered.length) issues.push('返回期间未完全覆盖所选范围');
  }
  for (const row of rows.slice().filter(r => r.section === 'trades' && r.fields.ibCommission != null && num(r.fields.ibCommission) !== '0')) {
    rows.push({...row, id: 'r' + rows.length, section: 'income', type: 'Commission', currency: row.fields.ibCommissionCurrency || '', fields: {...row.fields, amount: row.fields.ibCommission, currency: row.fields.ibCommissionCurrency || ''}});
  }
  // Stable sort preserves the assigned numeric row order within a report date.
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const overview = summarizeReport(daily, requested, currency, rows, issues, statements.every(s => 'CashTransactions' in s && 'Trades' in s));
  if(issueCodes.length)overview.issueCode=issueCodes[0];
  if (overview.ending === null && !issues.some(issue => /^DAILY_ROW_/.test(issue))) {
    const last = statements.filter(s => s.toDate <= requested.to && s.toDate >= requested.from).sort((a, b) => a.toDate.localeCompare(b.toDate)).at(-1);
    overview.ending = num(last?.ChangeInNAV?.endingValue);
  }
  return {version: REPORT_VIEW_VERSION, hash, requested, coverage, account: '••••' + [...accounts][0].slice(-4), currency, issues,issueCodes,
    sections: REPORT_SECTIONS.map(id => ({id, available: available.has(id), count: rows.filter(row => row.section === id).length})), rows, overview};
}
function summarizeReport(statements: Record<string, any>[], range: ReportRange, currency: string, rows: ReportRow[], issues: string[], incomeComplete: boolean): ReportOverview {
  const result: ReportOverview = {currency, opening: null, openingDate: dateAt(calendarDay(range.from) - 1), openingBasis: 'previous-calendar-day', ending: null, profit: null, netFlow: null, twr: null, mwr: null, points: [], valuations: [], issue: null, income: []};
  const ordered = statements.slice().sort((a, b) => a.toDate.localeCompare(b.toDate));
  let incomeFlowIssue: string | null = rows.some(row => row.sourceSection === 'CashTransactions' && !isKnownCashType(row.type))
    ? '现金流水类型尚未核验' : null;
  try {
    if (currency !== 'USD') throw Error('当前概览仅支持 USD 基础币种');
    if (issues.length) throw Error(issues[0]);
    if (!ordered.length) throw Error('需要按日拆分的报表才能计算期间表现');
    const byDate = new Map(ordered.map(s => [s.toDate, s]));
    if (byDate.size !== ordered.length) throw Error('日报日期重复，待核查');
    for (let day = calendarDay(range.from); day <= calendarDay(range.to); day++) {
      const date = dateAt(day), weekday = new Date(day * 86400000).getUTCDay();
      if (weekday !== 0 && weekday !== 6 && !byDate.has(date)) throw Error(`未确认 ${date} 的日报覆盖，期间指标暂不可用`);
    }
    let previous: DecimalJs | null = null, flow = new D(0), twr = new D(1);
    const days: Day[] = [];
    let flowIssue: string | null = null;
    for (const s of ordered) {
      const start = amount(s.ChangeInNAV?.startingValue), end = amount(s.ChangeInNAV?.endingValue), net = amount(s.ChangeInNAV?.depositsWithdrawals);
      try {
        const calculated = externalNetFlow(s.toDate, currency, 'CashTransactions' in s ? list<Row>(s.CashTransactions?.CashTransaction) : undefined);
        if (!flowMatches(calculated,s.ChangeInNAV?.depositsWithdrawals)) throw Error('外部净入出金与现金流水不一致');
      } catch(error) {
        flowIssue = (error as Error).message;
        if(error instanceof FlowError && ['UNKNOWN_CASH_TYPE','DUPLICATE_CASH','CASH_REPORT_DATE'].includes(error.code)) incomeFlowIssue = flowIssue;
      }
      const rate = dailyTwr(s.ChangeInNAV?.twr);
      if (previous !== null && !previous.eq(start)) throw Error('日报净资产衔接不一致');
      const eq = list<Row>(s.EquitySummaryInBase?.EquitySummaryByReportDateInBase).find(r => r.reportDate === s.toDate);
      if (!eq || !amount(eq.total).eq(end) || num(eq.dividendAccruals) === null || num(eq.interestAccruals) === null) throw Error('缺少完整的净资产及应计余额');
      for (const tag of ['Transfers', 'CorporateActions']) {
        if (s[tag] && Object.values(s[tag]).some(v => v && typeof v === 'object')) throw Error('报表含待核查事件，期间计算已隔离');
      }
      if (previous === null) result.opening = start.toFixed();
      previous = end; flow = flow.plus(net); twr = twr.times(rate.div(100).plus(1));
      days.push({date: s.toDate, nav: end.toFixed(), netFlow: net.toFixed()} as Day);
      result.valuations!.push({date: s.toDate, opening: start.toFixed(), nav: end.toFixed(), netFlow: net.toFixed(), dailyTwr: rate.toFixed()});
      result.points.push({date: s.toDate, nav: end.toFixed(), twr: twr.minus(1).times(100).toFixed(), mwr: null});
    }
    const dietz = summarizePerformance({status: 'passed', days}, result.opening, dateAt(calendarDay(range.from) - 1));
    result.points.forEach((p, i) => {p.mwr = dietz.points[i]?.mwr ?? null;});
    result.ending = previous!.toFixed(); result.netFlow = flow.toFixed(); result.profit = previous!.minus(result.opening!).minus(flow).toFixed();
    result.twr = result.points.at(-1)!.twr; result.mwr = result.points.at(-1)!.mwr;
    if (flowIssue) {
      result.issue = flowIssue; result.profit = result.netFlow = result.mwr = null;
      result.points.forEach(point => {point.mwr = null;});
    }
    result.points.unshift({date: dateAt(calendarDay(range.from) - 1), nav: result.opening, twr: '0', mwr: !flowIssue && amount(result.opening).gt(0) ? '0' : null});
  } catch (e) {
    result.issue = (e as Error).message;
    result.issueCode = e instanceof AccountingError ? e.code : null;
    result.opening = result.profit = result.netFlow = result.twr = result.mwr = null;
    result.points = [];
    result.valuations = [];
    // A broker's period ending NAV can still be read without complete history.
    const last = ordered.at(-1); result.ending = issues.some(issue => /^DAILY_ROW_/.test(issue)) ? null : num(last?.ChangeInNAV?.endingValue);
  }
  const categories = [{key: 'dividend', label: '股息', test: /Dividend|Payment In Lieu/i}, {key: 'interest', label: '利息', test: /Interest/i},
    {key: 'fee', label: '佣金与费用', test: /Fee/i}, {key: 'tax', label: '预扣税', test: /Tax/i}];
  for (const category of categories) {
    let value = new D(0), issue: string | null = null;
    try {
      if(incomeFlowIssue) throw Error(incomeFlowIssue);
      if (!incomeComplete || currency !== 'USD' || issues.length || /覆盖|隔离|衔接/.test(result.issue || '')) throw Error('缺少完整的收支区段或存在来源冲突');
      for (const row of rows.filter(r => r.sourceSection === 'CashTransactions' && category.test.test(r.type))) {
        if (!row.currency) throw Error('流水缺少币种，无法折算本类收支');
        const fx = row.currency === currency ? new D(1) : amount(row.fields.fxRateToBase);
        if (fx.lte(0)) throw Error('缺少有效折算汇率');
        value = value.plus(amount(row.fields.amount).times(fx));
      }
      if (category.key === 'fee') for (const row of rows.filter(r => r.section === 'trades')) {
        // The amount is already signed by IBKR. Commission currency may differ.
        const commission = amount(row.fields.ibCommission);
        if (commission.isZero()) continue;
        let fx = new D(1);
        if (row.fields.ibCommissionCurrency !== currency) {
          if (!row.fields.ibCommissionCurrency) throw Error('缺少佣金币种');
          const statement = statements.find(s => s.toDate === row.date);
          const rates = list<Row>(statement?.ConversionRates?.ConversionRate).filter(r => r.fromCurrency === row.fields.ibCommissionCurrency &&
            r.toCurrency === currency && effectiveFxDate(r, row.date) === row.date);
          if (rates.length !== 1) throw Error('无法确认佣金币种在成交报告日的唯一汇率');
          fx = amount(rates[0].rate); if (fx.lte(0)) throw Error('缺少佣金币种的有效汇率');
        }
        value = value.plus(commission.times(fx));
      }
    } catch (e) {issue = (e as Error).message;}
    result.income.push({key: category.key, label: category.label, amount: issue ? null : value.toFixed(), issue});
  }
  return result;
}
export function reportMetadata(report: ReadableReport): ReportMetadata {const {rows: _, ...meta} = report; return meta;}
export type ReportRowsPage = {rows: ReportRow[]; total: number; page: number; currencies: string[]; types: string[]; available: boolean};
export function reportRows(report: ReadableReport, query: URLSearchParams): ReportRowsPage {
  const section = query.get('section') as ReportSection;
  if (!REPORT_SECTIONS.includes(section)) throw new AccountingError('REPORT_SECTION', '请选择有效分类');
  const page = Number(query.get('page') || 1), q = (query.get('q') || '').trim().toLowerCase(), currency = query.get('currency'), type = query.get('type'), group = query.get('group');
  if (!Number.isInteger(page) || page < 1 || page > 10000 || q.length > 120) throw new AccountingError('REPORT_PAGE', '查询条件无效');
  const all = report.rows.filter(r => r.section === section);
  const category = {dividend: /Dividend|Payment In Lieu/i, interest: /Interest/i, fee: /Fee|Commission/i, tax: /Tax/i}[group || ''];
  const filtered = all.filter(r => (!q || (r.symbol + ' ' + Object.values(r.fields).join(' ')).toLowerCase().includes(q)) && (!currency || r.currency === currency) && (!type || r.type === type) && (!category || category.test(r.type)));
  return {rows: filtered.slice((page - 1) * 20, page * 20), total: filtered.length, page, currencies: [...new Set(all.map(r => r.currency).filter(Boolean))].sort(),
    types: [...new Set(all.map(r => r.type))].sort(), available: report.sections.find(s => s.id === section)!.available};
}
