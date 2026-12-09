import {env} from 'cloudflare:workers';
import Decimal from 'decimal.js';
import {AccountingError, sha256, type Snapshot, type Statement, type Row} from './accounting';
import {bindings, currentSnapshot, currentHeader, type SnapshotHeader} from './store';
import {checkedObject, storeObject, archiveStatements, readSourceManifest, type ObjectRef} from './source-archive';
import {positionAverageCosts} from './position-average-cost';
import {summarizePerformance} from './performance';
import {summarizeOptions, type OptionsLedger} from './options-summary';
import {summarizeAllocation} from './overview-allocation';
import {readOptionSource} from './options-source';
import type {OverviewData, PositionsData, OptionsData, CashData, DetailData, PerformanceLedger} from './ledger-view-types';

const VIEW_VERSION=2;
type Counts = {currency:string; type:string; count:number}[];
type ViewManifest = {version:number; contextReady:boolean; snapshotId:string; asOf:string; period:string[];
  overview:ObjectRef; positions:ObjectRef; options:ObjectRef; optionInput:ObjectRef; performance:ObjectRef;
  details:Record<string,ObjectRef>; cash:{latest:PositionsData['latest'];currencies:string[];types:string[];parts:{ref:ObjectRef;counts:Counts}[]}};
export async function optionsConfigurationKey() {return sha256(new TextEncoder().encode(env.OPTION_CASH_EQUIVALENTS||''));}
const inflight=new Map<string,Promise<ViewManifest>>();
export async function createViews(id:string, snapshot:Snapshot, statements?:Statement[], renew=async()=>{}, requireContext=true) {
  const header={snapshotId:id,asOf:snapshot.period[1]}, latest=snapshot.days.at(-1)!;
  const averageCosts=positionAverageCosts(snapshot);
  let opening:string|null=null, instruments:Row[]=[], fx:Row[]=[];
  if(statements) {
    const first=statements.find(s=>s.date===snapshot.period[0]);
    opening=(first?.node.ChangeInNAV as Row)?.startingValue??null;
    instruments=statements.filter(s=>s.date===latest.date).flatMap(s=>s.instruments||[]);
    fx=statements.flatMap(s=>{
      const rows=(s.node.Trades as {Trade:Row[]|Row}).Trade;
      return (Array.isArray(rows)?rows:rows?[rows]:[]).filter(t=>t.assetCategory==='CASH');
    });
  } else if (requireContext) {
    // Legacy snapshots are upgraded from their recorded, hash-verified sources.
    for(const source of snapshot.sources) {
      const meta=await bindings().db.prepare('SELECT object_key,name FROM sources WHERE hash=?').bind(source.hash).first<{object_key:string;name:string}>();
      const object=meta&&await bindings().bucket.get(meta.object_key);
      if(!object) throw new AccountingError('MISSING_SOURCE','补建页面所需原文暂不可读取');
      const detail=await readOptionSource(new Uint8Array(await object.arrayBuffer()),meta!.name,source.hash,latest.date,snapshot.period[0]);
      if (detail.openingNav !== null) {
        if (opening !== null && !new Decimal(opening).eq(detail.openingNav)) throw new AccountingError('OPENING_NAV_CONFLICT','期初净资产来源不一致');
        opening=detail.openingNav;
      }
      instruments.push(...detail.instruments); fx.push(...detail.trades);
    }
  }
  const summary=summarizePerformance(snapshot,opening);
  const positions:PositionsData={...header,latest,averageCosts};
  const overview:OverviewData={...positions,latest:{...latest,positions:latest.positions.filter(p=>p.assetCategory==='STK').sort((a,b)=>new Decimal(b.baseValue).cmp(a.baseValue)).slice(0,4)},
    allocation:summarizeAllocation(snapshot),performance:{periodProfit:summary.periodProfit,points:summary.points.slice(-1)}};
  const pending=snapshot.cashEvents.filter(e=>e.settleDate>latest.date);
  const pendingIds=new Set(pending.map(e=>e.transactionID));
  const input:OptionsLedger={status:snapshot.status,days:snapshot.days.map(d=>d===latest?d:{date:d.date,rates:d.rates}),
    trades:snapshot.trades.filter(t=>t.assetCategory==='OPT'||pendingIds.has(t.tradeID)),cashEvents:pending};
  const optionInput=await storeObject('ledger/views/v2/options-input',{input,fx:fx.filter(t=>pendingIds.has(t.tradeID)),instruments,averageCosts});
  const details:Record<string,ObjectRef>={};
  const tradesByConid=new Map<string,Row[]>();
  for(const trade of snapshot.trades) {const rows=tradesByConid.get(trade.conid)||[];rows.push(trade);tradesByConid.set(trade.conid,rows);}
  const optionsByConid=new Map(snapshot.options.map(o=>[o.conid,o]));
  const ids=new Set([...latest.positions,...snapshot.trades,...snapshot.options].map(r=>r.conid).filter(Boolean));
  for(const conid of ids) {
    await renew();
    const trades=[...(tradesByConid.get(conid)||[])].reverse();
    const tradeIds=new Set(trades.map(t=>t.tradeID));
    const detail:DetailData={...header,latest:{...latest,positions:latest.positions.filter(p=>p.conid===conid)},
      averageCosts:{...averageCosts,byConid:averageCosts.byConid[conid]?{[conid]:averageCosts.byConid[conid]}:{}},trades,
      option:optionsByConid.get(conid)||null, assignments:snapshot.assignments.filter(a=>a.conid===conid||tradeIds.has(a.stockTradeId))};
    details[conid]=await storeObject('ledger/views/v2/detail',detail);
  }
  const cashMonths=new Map<string,Row[]>();
  for(const row of [...snapshot.cashEvents].reverse()) {
    const month=row.date.slice(0,6), rows=cashMonths.get(month)||[];rows.push(row);cashMonths.set(month,rows);
  }
  const parts:ViewManifest['cash']['parts']=[];
  for(const rows of cashMonths.values()) {
    await renew();
    const counts:Counts=[];
    for(const row of rows) {
      const count=counts.find(c=>c.currency===row.currency&&c.type===row.type);
      if(count) count.count++; else counts.push({currency:row.currency,type:row.type,count:1});
    }
    parts.push({ref:await storeObject('ledger/views/v2/cash',rows),counts});
  }
  const performance:PerformanceLedger={status:snapshot.status,opening,days:snapshot.days.map(({date,nav,dailyTwr,netFlow})=>({date,nav,dailyTwr,netFlow}))};
  const manifest:ViewManifest={version:VIEW_VERSION,contextReady:!!statements || requireContext,...header,period:snapshot.period,
    overview:await storeObject('ledger/views/v2/overview',overview),positions:await storeObject('ledger/views/v2/positions',positions),
    options:await storeObject('ledger/views/v2/options',{...positions,options:snapshot.options,events:snapshot.events}),optionInput,
    performance:await storeObject('ledger/views/v2/performance',performance),details,
    cash:{latest,currencies:[...new Set([...latest.cash.map(c=>c.currency),...snapshot.cashEvents.map(c=>c.currency)])].sort(),
      types:[...new Set(snapshot.cashEvents.map(c=>c.type))].sort(),parts}};
  return {manifest,ref:await storeObject('ledger/views/v2/manifests',manifest)};
}
async function registerViews(head:SnapshotHeader, created:Awaited<ReturnType<typeof createViews>>) {
  const {db}=bindings();
  let expected=head;
  for (let attempt=0; attempt<3; attempt++) {
    const saved=await db.prepare(`UPDATE snapshots SET view_key=?,view_hash=?,period_start=?
      WHERE id=? AND view_key IS ? AND view_hash IS ?`)
      .bind(created.ref.key,created.ref.hash,created.manifest.period[0],head.id,expected.view_key,expected.view_hash).run();
    if (saved.meta.changes) return created.manifest;
    const latest=await db.prepare('SELECT * FROM snapshots WHERE id=?').bind(head.id).first<SnapshotHeader>();
    if (!latest?.view_key || !latest.view_hash) throw Error('SNAPSHOT_VIEW_CHANGED');
    const winner=await checkedObject<ViewManifest>({key:latest.view_key,hash:latest.view_hash});
    if (winner.version===VIEW_VERSION && winner.snapshotId===head.id &&
      (winner.contextReady || !created.manifest.contextReady)) return winner;
    expected=latest;
  }
  throw Error('SNAPSHOT_VIEW_CHANGED');
}
async function views(head:SnapshotHeader, requireContext=false):Promise<ViewManifest> {
  if (head.view_key && head.view_hash) {
    const saved=await checkedObject<ViewManifest>({key:head.view_key,hash:head.view_hash});
    if (saved.version===VIEW_VERSION && saved.snapshotId===head.id && (!requireContext || saved.contextReady)) return saved;
  }
  const key=head.id+':'+requireContext;
  if (!inflight.has(key)) {
    const work=(async()=>{
      const current=await currentSnapshot(head.id);
      if (!current) throw Error('SNAPSHOT_MISSING');
      let statements:Statement[]|undefined;
      if (requireContext && head.archive_key && head.archive_hash) {
        statements=await archiveStatements(await readSourceManifest({key:head.archive_key,hash:head.archive_hash}));
      }
      const created=await createViews(head.id,current.data,statements,async()=>{},requireContext);
      return registerViews(head,created);
    })().finally(()=>inflight.delete(key));
    inflight.set(key,work);
  }
  return inflight.get(key)!;
}
export async function activeViewHead(expected:string|null) {
  const head=await currentHeader();
  if(expected && head?.id!==expected) throw new ViewError('SNAPSHOT_CHANGED',409,'账户数据已更新，请刷新页面');
  return head;
}
export class ViewError extends Error {
  constructor(public code:string,public status:number,message:string) {super(message);}
}
export async function performanceView(head:SnapshotHeader, requireOpening=true) {
  return checkedObject<PerformanceLedger>((await views(head,requireOpening)).performance);
}
export async function positionsView(head:SnapshotHeader) {return checkedObject<PositionsData>((await views(head)).positions);}
export async function pageView(head:SnapshotHeader, query:URLSearchParams) {
  const view=query.get('view');
  if(!['overview','positions','options','cash','detail'].includes(view||'')) throw new ViewError('INVALID_VIEW',400,'页面类型无效');
  const manifest=await views(head,view==='overview' || view==='options');
  if(view==='overview') return checkedObject<OverviewData>(manifest.overview);
  if(view==='positions') return checkedObject<PositionsData>(manifest.positions);
  if(view==='options') {
    const data=await checkedObject<Omit<OptionsData,'optionsSummary'|'configurationKey'>>(manifest.options);
    const context=await checkedObject<{input:OptionsLedger;fx:Row[];instruments:Row[];averageCosts:PositionsData['averageCosts']}>(manifest.optionInput);
    const preference=env.OPTION_CASH_EQUIVALENTS||'', configurationKey=await optionsConfigurationKey();
    if(query.has('configuration') && query.get('configuration')!==configurationKey) throw new ViewError('CONFIGURATION_CHANGED',409,'现金管理配置已更新，请刷新页面');
    return {...data,configurationKey,optionsSummary:summarizeOptions(context.input,preference.split(','),context.fx,context.instruments,context.averageCosts)};
  }
  if(view==='detail') {
    const conid=query.get('conid');
    if(!conid||!/^\d{1,30}$/.test(conid)) throw new ViewError('INVALID_CONTRACT',400,'合约标识无效');
    if(!manifest.details[conid]) throw new ViewError('CONTRACT_NOT_FOUND',404,'未找到该合约');
    return checkedObject<DetailData>(manifest.details[conid]);
  }
  const requested=Number(query.get('page')||1),currency=query.get('currency')||'',type=query.get('type')||'';
  if(!Number.isInteger(requested)||requested<1||requested>10000||(currency&&!manifest.cash.currencies.includes(currency))||(type&&!manifest.cash.types.includes(type))) throw new ViewError('INVALID_FILTER',400,'流水筛选或页码无效');
  const match=(r:{currency?:string;type?:string})=>(!currency||r.currency===currency)&&(!type||r.type===type);
  const total=manifest.cash.parts.reduce((n,p)=>n+p.counts.filter(match).reduce((n,c)=>n+c.count,0),0);
  const page=Math.min(requested,Math.max(1,Math.ceil(total/20))),rows:Row[]=[];
  let skip=(page-1)*20;
  for(const part of manifest.cash.parts) {
    const count=part.counts.filter(match).reduce((n,c)=>n+c.count,0);
    if(skip>=count) {skip-=count;continue;}
    const entries=(await checkedObject<Row[]>(part.ref)).filter(match);
    rows.push(...entries.slice(skip,skip+20-rows.length)); skip=0;
    if(rows.length===20) break;
  }
  const result:CashData={snapshotId:head.id,asOf:head.as_of,latest:manifest.cash.latest,rows,total,page,currencies:manifest.cash.currencies,types:manifest.cash.types};
  return result;
}
