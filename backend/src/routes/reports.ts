import {json} from '../security';
import {startReport, reportsList, getReport, reportView} from '../reports-store';
import {matchReport} from '../reports-match';
import {reportRows, validateReportRange} from '../reports';
import {reportThroughDate} from '../report-date';
import {readOptionEarnings} from '../option-earnings/service';
import {readStrikeDistances} from '../option-strike-distance/service';
import {type RouteContext,readLimited} from './http';
export async function reportsRoutes(context:RouteContext):Promise<Response|null> {
  const {request,url,path,method,actor,session}=context;
  if(path==='options/earnings'&&method==='GET')return json(await readOptionEarnings(url.searchParams));
  if(path==='options/strike-distance'&&method==='GET')return json(await readStrikeDistances(actor,url.searchParams));
  if(path==='reports/match'&&method==='GET')return json(await matchReport({from:url.searchParams.get('from')||'',to:url.searchParams.get('to')||''},url.searchParams.get('job')??undefined,url.searchParams.get('snapshot')??undefined));
  if(path==='reports'&&method==='GET')return json(await reportsList(Number(url.searchParams.get('page')||1)));
  if(path==='reports'&&method==='POST') {
    const body=JSON.parse(new TextDecoder().decode(await readLimited(request,2048)));
    if(!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>!['from','to','refresh'].includes(k)) || ('refresh' in body && typeof body.refresh!=='boolean'))return json({error:'INVALID_INPUT'},400);
    return json(await startReport(validateReportRange(body,reportThroughDate()),actor,body.refresh===true,request.headers.get('idempotency-key')||undefined),202);
  }
  const reportRoute=path.match(/^reports\/([a-f0-9-]{36})(?:\/(rows)(?:\/(r\d+))?)?$/);
  if(reportRoute&&method==='GET') {
    if(!reportRoute[2])return json(await reportView(reportRoute[1]));
    const {report}=await getReport(reportRoute[1]);
    if(!report)return json({error:'REPORT_NOT_READY',message:'报表尚未整理完成'},409);
    if(reportRoute[3]) {
      const row=report.rows.find(r=>r.id===reportRoute[3]);
      return row?json(row):json({error:'RECORD_NOT_FOUND'},404);
    }
    return json(reportRows(report,url.searchParams));
  }
  return null;
}
