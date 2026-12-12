import {sha256} from './storage/hash';
export {sha256} from './storage/hash';
import Decimal from 'decimal.js';
import {externalNetFlow, FlowError} from './external-flow';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import {AccountingError} from './accounting-error';
import {validateDaily, dailyDate, dailyTwr, executionRealized, effectiveFxDate, overlapNode} from './daily-validation';
export {AccountingError} from './accounting-error';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });
export const VERSION = 'fifo-1.1.0';
export type Row = Record<string, string>;
type Node = Record<string, unknown>;
export type Statement = { date: string; account: string; node: Node; instruments?: Row[] };
export type Source = { hash: string; name: string; size: number; statements: Statement[] };
export type Check = { comparisons: number; exceptions: number; maxDifference: string };
export type Difference = { kind: string; date: string; key: string; calculated: string; broker: string; difference: string };
export type Position = Row & { quantity: string; cost: string; value: string; unrealized: string; baseValue: string };
export type Day = {
  date: string; nav: string; brokerNav: string; cashBase: string; positionsBase: string;
  stockBase: string; optionsBase: string; accrual: string; dividendAccrual: string; interestAccrual: string;
  netFlow: string; cumulativeTwr: string; dailyTwr: string; rates: Row; positions: Position[]; cash: Row[];
};
export type Snapshot = {
  version: string; generatedAt: string; account: string; period: string[];
  sources: {hash: string; name: string; size: number; days: number}[];
  days: Day[]; trades: Row[]; cashEvents: Row[]; options: Row[]; assignments: Row[]; events: Row[];
  lots: Record<string, Row[]>; checks: Record<string, Check>; differences: Difference[];
  accrualItems: Row[]; status: 'passed' | 'quarantined';
};

function fail(code: string, message: string): never { throw new AccountingError(code, message); }
function rows(n: Node, section: string, tag: string): Row[] {
  const child = (n[section] as Node)?.[tag];
  if (!child) return [];
  return (Array.isArray(child) ? child : [child]) as Row[];
}
function attrs(n: Node, section: string): Row { return (n[section] || {}) as Row; }
function pick(r:Row,keys:string):Row {return Object.fromEntries(keys.split(' ').filter(k=>r[k]!==undefined&&r[k]!=='').map(k=>[k,r[k]]));}
function compact(n:Node,date:string):Node {
  const instrument='conid assetCategory subCategory symbol description currency multiplier underlyingConid underlyingSymbol putCall strike expiry';
  return {
    AccountInformation:pick(attrs(n,'AccountInformation'),'currency taxLotMatchingMethod'),
    CashReport:{CashReportCurrency:rows(n,'CashReport','CashReportCurrency').map(r=>pick(r,'currency levelOfDetail startingCash endingCash endingSettledCash'))},
    OpenPositions:{OpenPosition:rows(n,'OpenPositions','OpenPosition').filter(r=>r.levelOfDetail==='SUMMARY').map(r=>pick(r,`${instrument} levelOfDetail position markPrice positionValue costBasisMoney fifoPnlUnrealized fxRateToBase`))},
    Trades:{Trade:rows(n,'Trades','Trade').map(r=>pick(r,`${instrument} tradeID tradeDate reportDate dateTime settleDateTarget transactionType levelOfDetail quantity tradePrice proceeds ibCommission ibCommissionCurrency taxes netCash openCloseIndicator notes fifoPnlRealized buySell`))},
    CashTransactions:{CashTransaction:rows(n,'CashTransactions','CashTransaction').map(r=>pick(r,'currency amount transactionID settleDate reportDate dateTime type symbol description fxRateToBase'))},
    EquitySummaryInBase:{EquitySummaryByReportDateInBase:rows(n,'EquitySummaryInBase','EquitySummaryByReportDateInBase').filter(r=>r.reportDate===date).map(r=>pick(r,'reportDate total dividendAccruals interestAccruals slbCashCollateral slbDirectSecuritiesLent'))},
    ChangeInNAV:pick(attrs(n,'ChangeInNAV'),'startingValue endingValue twr depositsWithdrawals'),
    // IBKR can reorder the same daily FX table between file exports and API reports.
    // Canonicalize this unordered table; all rate values still participate in overlap checks.
    ConversionRates:{ConversionRate:rows(n,'ConversionRates','ConversionRate').filter(r=>r.toCurrency==='USD').map(r=>pick(r,'reportDate fromCurrency toCurrency rate')).sort((a,b)=>effectiveFxDate(a,date).localeCompare(effectiveFxDate(b,date))||a.fromCurrency.localeCompare(b.fromCurrency)||a.toCurrency.localeCompare(b.toCurrency)||a.rate.localeCompare(b.rate))},
    OptionEAE:{OptionEAE:rows(n,'OptionEAE','OptionEAE').map(r=>pick(r,`${instrument} tradeID date transactionType quantity proceeds`))},
    FIFOPerformanceSummaryInBase:{FIFOPerformanceSummaryUnderlying:rows(n,'FIFOPerformanceSummaryInBase','FIFOPerformanceSummaryUnderlying').filter(r=>r.conid&&['STK','OPT'].includes(r.assetCategory)).map(r=>pick(r,'conid assetCategory totalRealizedPnl'))},
    OpenDividendAccruals:{OpenDividendAccrual:rows(n,'OpenDividendAccruals','OpenDividendAccrual').map(r=>pick(r,'currency symbol reportDate exDate payDate quantity tax fee grossAmount netAmount actionID'))},
  };
}
function required(r: Row, fields: string[], context: string) {
  for (const field of fields) if (r[field] === undefined || r[field] === '') fail('MISSING_FIELD', `${context} 缺少必需字段 ${field}`);
}
const dec = (v: Decimal.Value = 0) => {
  try { const d = new Decimal(v); if (!d.isFinite()) throw Error(); return d; }
  catch { return fail('INVALID_NUMBER', '报表包含无效金额或数量'); }
};
const d = (r: Row | undefined, k: string) => dec(r?.[k] || 0);
const str = (v: Decimal.Value) => dec(v).toFixed();
const sum = (vs: Decimal.Value[]) => vs.reduce<Decimal>((s, v) => s.plus(v), dec());
const zero = () => dec();

export async function parseSource(bytes: Uint8Array, name: string): Promise<Source> {
  if (bytes.byteLength > 20 * 1024 * 1024) fail('FILE_TOO_LARGE', '单份 XML 最大 20 MB');
  const xml = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  if (/<!\s*(DOCTYPE|ENTITY)|<\s*(?:\w+:)?include\b/i.test(xml)) fail('UNSAFE_XML', '不接受 DTD、外部实体或 XInclude');
  if ((xml.match(/</g) || []).length > 400000) fail('XML_TOO_COMPLEX', 'XML 节点数超出上限');
  let depth = 0;
  for (const tag of xml.matchAll(/<\/?[A-Za-z_][^>]*>/g)) {
    if (tag[0].startsWith('</')) depth--;
    else if (!tag[0].endsWith('/>')) depth++;
    if (depth > 24) fail('XML_TOO_DEEP', 'XML 嵌套层级超出上限');
  }
  if (XMLValidator.validate(xml) !== true || !/^\s*(?:<\?xml[^>]*>\s*)?<FlexQueryResponse[\s>]/.test(xml)) fail('INVALID_XML', '需要完整的 IBKR Activity Flex XML');
  const parser = new XMLParser({ignoreAttributes:false, attributeNamePrefix:'', parseAttributeValue:false, parseTagValue:false});
  const statements: Statement[] = [];
  // Parse one day at a time to avoid materializing the entire XML tree in memory.
  for (const match of xml.matchAll(/<FlexStatement\s[\s\S]*?<\/FlexStatement>/g)) {
    const n = parser.parse(match[0]).FlexStatement as Node;
    const a = n as Row;
    required(a, ['accountId','fromDate','toDate'], '日报');
    dailyDate(a.fromDate); dailyDate(a.toDate);
    if (!/^\d{8}$/.test(a.toDate) || a.fromDate !== a.toDate) fail('DAILY_REQUIRED', '请导出按日拆分的 Flex 报表');
    for (const section of ['AccountInformation','CashReport','OpenPositions','Trades','CashTransactions','EquitySummaryInBase','ChangeInNAV','ConversionRates','OptionEAE','Transfers','CorporateActions','FIFOPerformanceSummaryInBase']) {
      if (!(section in n)) fail('MISSING_SECTION', `${a.toDate} 缺少区段 ${section}`);
    }
    if (attrs(n, 'AccountInformation').currency !== 'USD') fail('BASE_CURRENCY', '当前版本仅支持 USD 基础币种');
    if (attrs(n, 'AccountInformation').taxLotMatchingMethod !== 'FIFO') fail('COST_METHOD', '当前版本需要 FIFO 成本法');
    if (rows(n, 'Transfers','Transfer').length || rows(n, 'CorporateActions','CorporateAction').length) fail('UNSUPPORTED_EVENT', `${a.toDate} 存在转仓或公司行动，需单独核验后接入`);
    for (const t of rows(n,'Trades','Trade')) {
      required(t,['tradeID','conid','assetCategory','currency','quantity','tradePrice','multiplier','proceeds','ibCommission','settleDateTarget','dateTime','reportDate','transactionType'], '成交');
      if (t.levelOfDetail !== 'EXECUTION') fail('TRADE_GRAIN', 'Trades 必须使用 EXECUTION 明细');
      if (t.origTradeID || /(?:^|;)(Ca|Co)(?:;|$)/.test(t.notes || '')) fail('CORRECTION_REQUIRES_REVIEW', '检测到成交撤销或更正，已隔离候选批次');
      if (!['STK','OPT','CASH'].includes(t.assetCategory)) fail('UNSUPPORTED_ASSET', `尚未支持资产类型 ${t.assetCategory}`);
      if (!['ExchTrade','BookTrade'].includes(t.transactionType)) fail('UNSUPPORTED_TRADE', `尚未支持成交类型 ${t.transactionType}`);
      if (t.assetCategory !== 'CASH') required(t, ['netCash','openCloseIndicator'], '证券成交');
      if (t.assetCategory === 'OPT') required(t,['underlyingConid','underlyingSymbol','putCall','strike','expiry'], '期权');
      for (const key of ['quantity','tradePrice','multiplier','proceeds','ibCommission','taxes','netCash']) if (t[key]) dec(t[key]);
      if (d(t,'multiplier').lte(0) || d(t,'quantity').isZero()) fail('INVALID_TRADE', '成交数量或乘数无效');
    }
    for (const c of rows(n,'CashTransactions','CashTransaction')) required(c,['transactionID','currency','amount','settleDate','type'], '现金流水');
    for (const p of rows(n,'OpenPositions','OpenPosition').filter(p=>p.levelOfDetail==='SUMMARY')) {
      required(p,['conid','currency','position','markPrice','multiplier','costBasisMoney','positionValue','fifoPnlUnrealized','fxRateToBase'], '持仓');
      if (!['STK','OPT'].includes(p.assetCategory)) fail('UNSUPPORTED_ASSET', '持仓包含尚未支持的资产');
    }
    validateDaily(n,a.toDate);
    statements.push({date:a.toDate, account:a.accountId, node:compact(n,a.toDate), instruments:rows(n,'SecuritiesInfo','SecurityInfo').filter(r=>r.assetCategory==='OPT')});
    if (statements.length > 3000) fail('TOO_MANY_DAYS','单个导入最多 3,000 个日报');
  }
  if (!statements.length) fail('EMPTY_REPORT','报表中没有日度数据');
  return {hash:await sha256(bytes), name:name.replace(/[^\p{L}\p{N}_. -]/gu,'_').slice(0,120), size:bytes.byteLength, statements};
}

export function replay(sources: Source[]): Snapshot {
  return replayStatements(sources.flatMap(source=>source.statements), sources.map(s=>({hash:s.hash,name:s.name,size:s.size,days:s.statements.length})));
}
export function replayStatements(statements: Statement[], sourceMetadata: Snapshot['sources']): Snapshot {
  const ordered = new Map<string, Statement>();
  const accounts = new Set<string>();
  for (const s of statements) {
    validateDaily(s.node,s.date);
    accounts.add(s.account);
    const existing = ordered.get(s.date);
    if (existing && JSON.stringify(overlapNode(existing.node,s.date)) !== JSON.stringify(overlapNode(s.node,s.date))) fail('OVERLAP_CONFLICT', `${s.date} 存在不同版本报表，需人工复核，当前快照保留`);
    ordered.set(s.date,s);
  }
  if (accounts.size !== 1) fail('ACCOUNT_MISMATCH','每个看板仅支持同一个账户');
  const ss = [...ordered.values()].sort((a,b)=>a.date.localeCompare(b.date));
  if (!ss.length) fail('EMPTY_REPORT','没有可计算的日报');
  const dayDate = (v:string) => new Date(`${v.slice(0,4)}-${v.slice(4,6)}-${v.slice(6,8)}T00:00:00Z`);
  for (let day=dayDate(ss[0].date); day<=dayDate(ss.at(-1)!.date); day.setUTCDate(day.getUTCDate()+1)) {
    const key = day.toISOString().slice(0,10).replaceAll('-','');
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6 && !ordered.has(key)) fail('DATE_GAP', `${key} 缺少日报，不能发布连续账本`);
  }
  const allTrades=ss.flatMap(s=>rows(s.node,'Trades','Trade'));
  if (allTrades.length > 100000) fail('TOO_MANY_TRADES', '成交记录超出当前版本上限');
  const tradeMap = new Map(allTrades.map(t=>[t.tradeID,t]));
  if (tradeMap.size !== allTrades.length) fail('DUPLICATE_TRADE','发现重复成交 ID');
  const cashIds=ss.flatMap(s=>rows(s.node,'CashTransactions','CashTransaction').map(c=>c.transactionID));
  if (new Set(cashIds).size !== cashIds.length) fail('DUPLICATE_CASH','发现重复现金流水 ID');
  if (rows(ss[0].node,'OpenPositions','OpenPosition').length) fail('OPENING_LOTS_REQUIRED','期初已有持仓，需要导入完整的期初成本批次');
  const cash: Record<string, Decimal> = {}, settled: Record<string, Decimal> = {};
  const firstCash = rows(ss[0].node,'CashReport','CashReportCurrency');
  const seeds=firstCash.filter(r=>r.levelOfDetail==='Currency');
  for (const c of seeds.length ? seeds : [{...firstCash[0],currency:'USD'}]) {
    required(c,['currency','startingCash'], '期初现金'); cash[c.currency]=d(c,'startingCash'); settled[c.currency]=d(c,'startingCash');
  }
  const add=(r:Record<string,Decimal>, key:string, value:Decimal.Value) => {r[key]=(r[key]||zero()).plus(value);};
  const scheduled: Record<string, Record<string, Decimal>> = {};
  type Lot={q:Decimal;cost:Decimal;openDate:string;tradeId:string};
  const lots:Record<string,Lot[]>={}, qty:Record<string,Decimal>={}, meta:Record<string,Row>={};
  const checks:Record<string, Check>={}, differences:Difference[]=[];
  const check=(kind:string,date:string,key:string,calc:Decimal.Value,broker:Decimal.Value,tolerance='0.01')=>{
    const diff=dec(calc).minus(broker), a=checks[kind]||{comparisons:0,exceptions:0,maxDifference:'0'};
    a.comparisons++; a.maxDifference=str(Decimal.max(a.maxDifference,diff.abs()));
    if (diff.abs().gt(tolerance)) { a.exceptions++; if(differences.length<1000) differences.push({kind,date,key,calculated:str(calc),broker:str(broker),difference:str(diff)}); }
    checks[kind]=a;
  };
  const consume=(t:Row,extra=zero(),assignment=false):{realized:Decimal;credit:Decimal}=>{
    const cid=t.conid, q=d(t,'quantity'), size=q.abs(); let remaining=q, realized=zero(), removed=zero();
    const nc=d(t,'proceeds').plus(d(t,'taxes')).plus(d(t,'ibCommission')).plus(extra);
    lots[cid] ||= [];
    while (!remaining.isZero() && lots[cid].length && remaining.times(lots[cid][0].q).lt(0)) {
      const lot=lots[cid][0], close=Decimal.min(remaining.abs(),lot.q.abs());
      const cost=lot.cost.times(close).div(lot.q.abs()), part=nc.times(close).div(size);
      realized=realized.plus(part).minus(cost); removed=removed.plus(cost);
      const signed=lot.q.gt(0)?close:close.negated();
      lot.q=lot.q.minus(signed); lot.cost=lot.cost.minus(cost); remaining=remaining.plus(signed);
      if (lot.q.isZero()) lots[cid].shift();
    }
    if (!remaining.isZero()) lots[cid].push({q:remaining,cost:nc.negated().times(remaining.abs()).div(size),openDate:t.dateTime,tradeId:t.tradeID});
    add(qty,cid,q);
    if (assignment) {
      if (!remaining.isZero() || removed.gte(0)) fail('UNSUPPORTED_ASSIGNMENT','当前只支持已验证的空头期权实物指派');
      return {realized:zero(),credit:removed.negated()};
    }
    return {realized,credit:zero()};
  };
  const days:Day[]=[], tradeRows:Row[]=[], cashEvents:Row[]=[], assignments:Row[]=[], events:Row[]=[];
  const options:Record<string,Record<string,Decimal>>={}; let cumulative=dec(1);
  for (const s of ss) {
    const n=s.node, date=s.date;
    let ts=rows(n,'Trades','Trade').sort((a,b)=>a.dateTime.localeCompare(b.dateTime)||a.tradeID.localeCompare(b.tradeID,undefined,{numeric:true}));
    const realizedDay:Record<string,Decimal>={};
    for (const t of ts) {
      const cc=t.ibCommissionCurrency||t.currency, legs:Record<string,Decimal>={};
      if (t.assetCategory==='CASH') {
        const [base,quote]=t.symbol.split('.');
        if (!base||!quote||quote!==t.currency) fail('FX_PAIR','无法识别换汇的两个币种');
        check('fx_proceeds',date,t.tradeID,d(t,'quantity').times(d(t,'tradePrice')).negated(),d(t,'proceeds'),'0.000001');
        add(legs,base,d(t,'quantity')); add(legs,quote,d(t,'proceeds').plus(d(t,'taxes')));
      } else {
        if (cc!==t.currency) fail('COMMISSION_CURRENCY','证券佣金币种需单独转换核验');
        add(legs,t.currency,d(t,'proceeds').plus(d(t,'taxes')));
        check('security_proceeds',date,t.tradeID,d(t,'quantity').times(d(t,'tradePrice')).times(d(t,'multiplier')).negated(),d(t,'proceeds'),'0.000001');
        check('security_net_cash',date,t.tradeID,legs[t.currency].plus(d(t,'ibCommission')),d(t,'netCash'),'0.000001');
      }
      add(legs,cc,d(t,'ibCommission'));
      const schedule=scheduled[t.settleDateTarget] ||= {};
      for (const [c,v] of Object.entries(legs)) {add(cash,c,v);add(schedule,c,v);}
      add(schedule,cc,d(t,'ibCommission').negated());add(settled,cc,d(t,'ibCommission'));
      for(const [currency,amount] of Object.entries(legs)) cashEvents.push({date,settleDate:t.settleDateTarget,currency,amount:str(amount),type:t.assetCategory==='CASH'?'FX trade':'Security trade',transactionID:t.tradeID,symbol:t.symbol,buySell:t.buySell});
    }
    for (const e of rows(n,'CashTransactions','CashTransaction')) {
      add(cash,e.currency,d(e,'amount'));
      const settleDate=e.settleDate>date?e.settleDate:date;
      add(scheduled[settleDate] ||= {},e.currency,d(e,'amount'));
      cashEvents.push({...e,date});
    }
    for (const st of Object.keys(scheduled).sort()) if (st<=date) {for(const [c,v] of Object.entries(scheduled[st])) add(settled,c,v);delete scheduled[st];}
    const report=rows(n,'CashReport','CashReportCurrency');
    for (const r of report) required(r,['currency','endingCash','endingSettledCash'],'现金报告');
    const reported=report.filter(r=>r.levelOfDetail==='Currency');
    const byCurrency=Object.fromEntries((reported.length?reported:[{...report[0],currency:'USD'}]).map(r=>[r.currency,r]));
    const dailyCash:Row[]=[];
    for(const c of new Set([...Object.keys(cash),...Object.keys(byCurrency)])) {
      check('cash_trade_date',date,c,cash[c]||0,d(byCurrency[c],'endingCash'));
      check('cash_settled',date,c,settled[c]||0,d(byCurrency[c],'endingSettledCash'));
      dailyCash.push({currency:c,balance:str(cash[c]||0),brokerBalance:str(d(byCurrency[c],'endingCash')),settled:str(settled[c]||0),unsettled:str((cash[c]||zero()).minus(settled[c]||0))});
    }
    const eaes=rows(n,'OptionEAE','OptionEAE'), assignmentIds=new Set<string>(), links:Record<string,string>={};
    for(const e of eaes) {
      const t=tradeMap.get(e.tradeID);
      if(!t) fail('EAE_LINK','期权事件缺少对应成交');
      for(const k of ['conid','quantity','proceeds']) if(e[k]!==t[k]) fail('EAE_CONFLICT','期权事件和成交字段冲突');
      check('eae_execution_links',date,e.tradeID,1,1,'0');
      if(e.assetCategory==='OPT') events.push({...e,date});
      if(e.transactionType==='Assignment' && e.assetCategory==='OPT') {
        assignmentIds.add(e.tradeID);
        const matches=eaes.filter(u=>u.assetCategory==='STK'&&u.conid===e.underlyingConid&&d(u,'quantity').eq(d(e,'quantity').times(d(e,'multiplier')).times(e.putCall==='C'?-1:1)));
        if(matches.length!==1) fail('ASSIGNMENT_DELIVERY','指派缺少唯一对应的股票交割');
        links[e.tradeID]=matches[0].tradeID;
      } else if(e.assetCategory==='OPT' && e.transactionType!=='Expiration') fail('UNSUPPORTED_OPTION_EVENT',`期权事件 ${e.transactionType} 尚未验证`);
    }
    ts=ts.sort((a,b)=>Number(assignmentIds.has(b.tradeID))-Number(assignmentIds.has(a.tradeID))||a.dateTime.localeCompare(b.dateTime)||a.tradeID.localeCompare(b.tradeID,undefined,{numeric:true}));
    const premiumByStock:Record<string,Decimal>={};
    for(const t of ts) {
      if(t.assetCategory==='CASH') continue;
      meta[t.conid]=t;
      const adjustment=premiumByStock[t.tradeID]||zero(), isAssign=assignmentIds.has(t.tradeID);
      const brokerRealized=executionRealized(t);
      const {realized,credit}=consume(t,adjustment,isAssign);
      if(isAssign) {premiumByStock[links[t.tradeID]]=credit;assignments.push({date,option:t.symbol,conid:t.conid,currency:t.currency,optionTradeId:t.tradeID,stockTradeId:links[t.tradeID],premium:str(credit)});}
      check('realized_per_execution',date,t.tradeID,realized,brokerRealized);
      add(realizedDay,t.conid,realized);
      tradeRows.push({...t,calculatedRealized:str(realized),brokerRealized:str(brokerRealized),assignmentPremiumAdjustment:str(adjustment),transferredPremium:str(credit)});
      if(t.assetCategory==='OPT') {
        const o=options[t.conid] ||= {};
        for(const [key,v] of Object.entries({netPremiumCash:d(t,'netCash'),realized,transferredToStock:credit,receivedGross:Decimal.max(d(t,'proceeds'),0),paidGross:Decimal.min(d(t,'proceeds'),0),commissions:d(t,'ibCommission'),taxes:d(t,'taxes')})) add(o,key,v);
      }
    }
    const pos=Object.fromEntries(rows(n,'OpenPositions','OpenPosition').filter(p=>p.levelOfDetail==='SUMMARY').map(p=>[p.conid,p]));
    const positions:Position[]=[];
    for(const cid of new Set([...Object.keys(qty),...Object.keys(pos)])) {
      const e=pos[cid], q=qty[cid]||zero(), cost=sum((lots[cid]||[]).map(l=>l.cost));
      check('position_quantity',date,cid,q,d(e,'position'),'0.00000001');
      check('position_fifo_cost',date,cid,cost,d(e,'costBasisMoney'));
      if(e) {
        const value=q.times(d(e,'markPrice')).times(d(e,'multiplier')), unrealized=value.toDecimalPlaces(2).minus(cost);
        check('position_mark_value',date,cid,value,d(e,'positionValue'));
        check('position_unrealized',date,cid,unrealized,d(e,'fifoPnlUnrealized'));
        positions.push({...e,quantity:str(q),cost:str(cost),value:str(value),unrealized:str(unrealized),baseValue:str(value.toDecimalPlaces(2).times(d(e,'fxRateToBase')))});
      }
    }
    const rates:Row={USD:'1'};
    for(const e of rows(n,'ConversionRates','ConversionRate')) if(e.toCurrency==='USD'&&effectiveFxDate(e,date)===date) rates[e.fromCurrency]=e.rate;
    const rate=(c:string) => {if(!rates[c]) fail('MISSING_FX',`${date} 缺少 ${c}/USD 汇率`); return dec(rates[c]);};
    const fifo=Object.fromEntries(rows(n,'FIFOPerformanceSummaryInBase','FIFOPerformanceSummaryUnderlying').filter(e=>e.conid&&['STK','OPT'].includes(e.assetCategory)).map(e=>[e.conid,e]));
    for(const cid of new Set([...Object.keys(realizedDay),...Object.keys(fifo)])) {
      const m=meta[cid];if(!m) fail('UNKNOWN_INSTRUMENT','存在未纳入账本的证券收益');
      check('daily_realized_summary_base',date,cid,(realizedDay[cid]||zero()).times(rate(m.currency)),d(fifo[cid],'totalRealizedPnl'));
    }
    const eq=rows(n,'EquitySummaryInBase','EquitySummaryByReportDateInBase').find(e=>e.reportDate===date);
    if(!eq) fail('MISSING_NAV',`${date} 缺少净资产`);
    required(eq,['total','dividendAccruals','interestAccruals'],'净资产');
    const cashBase=sum(Object.entries(cash).filter(([,v])=>!v.isZero()).map(([c,v])=>v.times(rate(c))));
    const stockBase=sum(positions.filter(p=>p.assetCategory==='STK').map(p=>p.baseValue));
    const optionsBase=sum(positions.filter(p=>p.assetCategory==='OPT').map(p=>p.baseValue));
    const positionsBase=stockBase.plus(optionsBase), accrual=d(eq,'dividendAccruals').plus(d(eq,'interestAccruals'));
    const slb=d(eq,'slbCashCollateral').plus(d(eq,'slbDirectSecuritiesLent'));
    check('securities_lending_net',date,'SLB',slb,0);
    const nav=cashBase.plus(positionsBase).plus(accrual).plus(slb);
    check('reconstructed_nav',date,'USD',nav,d(eq,'total'));
    const change=attrs(n,'ChangeInNAV'); required(change,['twr','endingValue','startingValue','depositsWithdrawals'],'净资产变动');
    check('nav_change_report',date,'USD',d(change,'endingValue'),d(eq,'total'));
    const prev=days.at(-1);if(prev) check('nav_continuity',date,'USD',d(change,'startingValue'),dec(prev.brokerNav));
    try {check('external_net_flow',date,'USD',externalNetFlow(date,'USD',rows(n,'CashTransactions','CashTransaction')),dec(change.depositsWithdrawals));}
    catch(error) {if(error instanceof FlowError) fail(error.code,error.message); throw error;}
    cumulative=cumulative.times(dailyTwr(change.twr).div(100).plus(1));
    days.push({date,nav:str(nav),brokerNav:eq.total,cashBase:str(cashBase),positionsBase:str(positionsBase),stockBase:str(stockBase),optionsBase:str(optionsBase),accrual:str(accrual),dividendAccrual:eq.dividendAccruals,interestAccrual:eq.interestAccruals,netFlow:change.depositsWithdrawals,cumulativeTwr:str(cumulative.minus(1).times(100)),dailyTwr:change.twr,rates,positions,cash:dailyCash});
  }
  const last=days.at(-1)!;
  const optionRows:Row[]=Object.entries(options).map(([cid,o])=>{
    const m=meta[cid], cost=sum((lots[cid]||[]).map(l=>l.cost)), p=last.positions.find(p=>p.conid===cid);
    check('option_cash_pnl_bridge',last.date,cid,(o.realized||zero()).plus(o.transferredToStock||0).minus(cost),o.netPremiumCash||0);
    return {...m,...Object.fromEntries(Object.entries(o).map(([k,v])=>[k,str(v)])),endingQuantity:str(qty[cid]||0),endingCost:str(cost),unrealized:p?.unrealized||'0',marketValue:p?.value||'0'};
  });
  return {version:VERSION,generatedAt:new Date().toISOString(),account:`••••${ss[0].account.slice(-4)}`,period:[ss[0].date,last.date],sources:sourceMetadata,days,trades:tradeRows,cashEvents,options:optionRows,assignments,events,lots:Object.fromEntries(Object.entries(lots).map(([cid,ls])=>[cid,ls.map(l=>({quantity:str(l.q),cost:str(l.cost),openDate:l.openDate,tradeId:l.tradeId}))])),checks,differences,accrualItems:rows(ss.at(-1)!.node,'OpenDividendAccruals','OpenDividendAccrual'),status:Object.values(checks).some(c=>c.exceptions)?'quarantined':'passed'};
}
