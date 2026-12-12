// This module only runs inside the loopback demo server. Source documents
// come entirely from the synthetic ledger, never from a file or a request.
import {XMLBuilder} from 'fast-xml-parser';
import {readReportXml, reportMetadata, reportRows} from '../../backend/src/reports';
import type {PublicReportJob} from '../../backend/src/reports-store';
import type {ReportMatch} from '../../backend/src/reports-match';
import {asOf, performance, positions, snapshotId, trades} from './ledger';

const builder = new XMLBuilder({ignoreAttributes:false, suppressEmptyNode:true});
const {latest, averageCosts} = positions;
const attributes = (row: Record<string,string>) =>
  Object.fromEntries(Object.entries(row).map(([name,value])=>['@_'+name,value]));

async function makeSample(period: 'all'|'1m'|'3m', id:string) {
  const {points,start,end}=performance(period,'twr');
  const statements=points.slice(1).map(({date,nav},i)=>{
    const opening=points[i].nav;
    if (!nav || !opening) throw Error('Incomplete synthetic NAV series');
    const closing=date===asOf;
    return {
      ...attributes({accountId:'SYNTHETIC-DEMO',fromDate:date,toDate:date}),
      AccountInformation:attributes({currency:'USD'}),
      CashReport:{CashReportCurrency: closing ? latest.cash.map(row=>attributes({
        currency:row.currency,endingCash:row.balance,endingSettledCash:row.settled,
      })) : []},
      OpenPositions:{OpenPosition: closing ? latest.positions.map(p=>attributes({
        conid:p.conid,levelOfDetail:'SUMMARY',symbol:p.symbol,currency:p.currency,position:p.quantity,
        multiplier:p.multiplier,markPrice:p.markPrice,positionValue:p.value,costBasisMoney:p.cost,
        costBasisPrice:averageCosts.byConid[p.conid].unitPrice!,fifoPnlUnrealized:p.unrealized,
      })) : []},
      Trades:{Trade:trades.filter(t=>t.reportDate===date).map(t=>attributes({
        ...t,levelOfDetail:'EXECUTION',proceeds:t.netCash,ibCommissionCurrency:t.currency,
      }))},
      CashTransactions:{},ConversionRates:{},Transfers:{},CorporateActions:{},
      EquitySummaryInBase:{EquitySummaryByReportDateInBase:attributes({
        reportDate:date,total:nav,dividendAccruals:latest.dividendAccrual,interestAccruals:closing?latest.interestAccrual:'0',
      })},
      ChangeInNAV:attributes({startingValue:opening,endingValue:nav,depositsWithdrawals:'0',
        twr:((Number(nav)/Number(opening)-1)*100).toFixed(12)}),
    };
  });
  const xml:string=builder.build({FlexQueryResponse:{FlexStatements:{FlexStatement:statements}}});
  const report=await readReportXml(xml,{from:start,to:end});
  const at='2026-12-12T01:00:00.000Z';
  const job:PublicReportJob={id,from:start,to:end,status:'ready',stage:'模拟报表',createdAt:at,
    updatedAt:at,error:null,contentHash:report.hash};
  return {job,report,xml};
}

const archive=()=>Promise.all((['all','1m','3m'] as const).map((period,i)=>
  makeSample(period,'de000000-0000-4000-8000-00000000001'+i)));
let saved: ReturnType<typeof archive> | undefined;

export async function previewReport(path:string, query:URLSearchParams) {
  const entries=await (saved??=archive());
  const base={configured:false,latestDate:asOf};
  if (path==='/api/v1/reports') {
    return {...base,total:entries.length,jobs:(query.get('page')||'1')==='1'?entries.map(e=>e.job):[]};
  }
  if (path==='/api/v1/reports/match') {
    const requested={from:query.get('from')||'',to:query.get('to')||''};
    const valid=query.get('snapshot')===snapshotId;
    const item=valid && entries.find(({job})=>job.from===requested.from && job.to===requested.to &&
      (!query.has('job')||query.get('job')===job.id));
    return {...base,requested,status:!valid?'source-mismatch':item?'matched':'missing',task:null,
      match:item?{job:item.job,report:reportMetadata(item.report)}:null} satisfies ReportMatch;
  }
  for (const {job,report,xml} of entries) {
    const prefix='/api/v1/reports/'+job.id;
    if (path===prefix) return {job,report:reportMetadata(report)};
    if (path===prefix+'/rows') return reportRows(report,query);
    if (path==='/api/v1/sources/'+report.hash) return xml;
  }
  return null;
}
