import type {FinancialPeriod, Research, RevenueSegments} from './types';
import {hasStatementAdapter, microsoftReport, moutaiReports, tencentReports, type IssuerReport} from './issuer-reports';
import {readIssuerDocument} from './issuer-store';
import {emptySegments, type IssuerDocument} from './report-evidence';
import {priorPeriod,statementWindow} from './periods';
import {mergeIssuerStatements,compareSegments} from './statement-model';
import {bindings} from '../storage/bindings';
import {chinaPeriodReports} from './cninfo';

export async function supplementStatements(research:Research,selected:FinancialPeriod,refresh=false):Promise<Research> {
  const stock=research.instrument;
  if(!hasStatementAdapter(stock)) {
    const next=structuredClone(research),history=statementWindow(selected,next.periods),base=priorPeriod(selected,next.periods);
    const targets=[...history,...(base?[base]:[])];
    if(stock.market==='CN')for(let i=0;i<targets.length;i+=2)await Promise.allSettled(targets.slice(i,i+2).map(async p=>{
      if(!p.reports?.length)p.reports=await chinaPeriodReports(stock,p.end);
    }));
    for(const p of history)for(const value of Object.values(p.values))if(value.comparison?.period)
      value.comparison.reports=next.periods.find(v=>v.id===value.comparison!.period!.id)?.reports;
    next.statementHistory={...next.statementHistory,[selected.id]:history};return next;
  }
  const history=statementWindow(selected,research.periods),reports:IssuerReport[]=[];
  try {
    if(stock.market==='HK') {
      const index=await tencentReports(refresh);
      for(const p of history) {
        // A Q4 diluted EPS must be explicitly disclosed, e.g. in the next Q1
        // comparison column. Annual minus nine-month EPS is never a quarter.
        const following=p.end.endsWith('12-31')?index.find(r=>r.end===(Number(p.end.slice(0,4))+1)+'-03-31'):undefined;
        const report=following||index.find(r=>r.end===p.end);if(report&&!reports.some(r=>r.material.url===report.material.url))reports.push(report);
      }
    } else for(const p of [...history,...(priorPeriod(selected,research.periods)?[priorPeriod(selected,research.periods)!]:[])]) {
      const report=microsoftReport(p);if(report&&!reports.some(r=>r.end===report.end))reports.push(report);
    }
  } catch {return {...research,issues:[...research.issues,'公司公告目录暂时无法核验，请重试或打开官方披露目录。']};}
  const documents:IssuerDocument[]=[];
  // Bound PDF parsing/network concurrency and merge older reports first, so
  // current comparative columns take precedence over an older edition.
  const ordered=reports.sort((a,b)=>a.end.localeCompare(b.end));
  for(let i=0;i<ordered.length;i+=2)documents.push(...await Promise.all(ordered.slice(i,i+2).map(r=>readIssuerDocument(stock,r,refresh))));
  return mergeIssuerStatements(research,documents,selected);
}

const segmentPending=new Map<string,Promise<RevenueSegments>>();
async function moutaiDocument(stock:Research['instrument'],end:string,refresh:boolean) {
  let last:IssuerDocument|undefined;
  for(const report of (await moutaiReports(stock,end)).slice(0,3)) {
    const document=await readIssuerDocument(stock,report,refresh);last=document;
    // Older operating notices can disclose Q3 alone while the quarterly report
    // contains the nine-month product table. Scope comes from the table itself.
    if(document.segments.some(s=>s.period.mode==='cumulative'))return document;
  }
  return last;
}
export async function revenueSegments(research:Research,p:FinancialPeriod,refresh=false):Promise<RevenueSegments> {
  const db=bindings().db,key='research-segments:v1:'+research.instrument.id+':'+p.id;
  const row=await db.prepare('SELECT value FROM app_state WHERE key=?').bind(key).first<{value:string}>();
  const old=row?JSON.parse(row.value) as RevenueSegments&{attemptedAt:string}:null;
  if(old&&Date.now()-Date.parse(old.attemptedAt||old.checkedAt)<(refresh?10000:old.stale?120000:old.status==='ready'?86400000:7200000))return old;
  if(!segmentPending.has(key))segmentPending.set(key,(async()=>{
    let result=emptySegments(research.instrument,p);
    try {
      const stock=research.instrument;let report:IssuerReport|undefined,china:IssuerDocument|undefined;
      if(stock.market==='HK'&&['00700','80700'].includes(stock.code))report=(await tencentReports(refresh)).find(r=>r.end===p.end);
      else if(stock.id==='NASDAQ:MSFT')report=microsoftReport(p);
      else if(stock.id==='SH:600519')china=await moutaiDocument(stock,p.end,refresh);
      if(report||china) {
        const doc=china||await readIssuerDocument(stock,report!,refresh),found=doc.segments.find(s=>s.period.id===p.id);
        if(found)result={...found,stale:doc.stale,issues:[...found.issues,...doc.issues]};
        else {
          const alternative=doc.segments.find(s=>s.period.end===p.end&&s.period.mode==='cumulative');
          result={...result,issues:doc.issues,stale:doc.stale,...(alternative?{alternative:alternative.period,sources:alternative.sources,note:'本季构成尚未收录。这份公告列示年初至报告期末的主营业务收入。'}:{})};
          if(doc.issues.length&&!doc.cells.length&&!doc.segments.length)result.status='error';
        }
        if(found&&stock.id==='SH:600519') {
          const priorEnd=(Number(p.end.slice(0,4))-1)+p.end.slice(4),base=await moutaiDocument(stock,priorEnd,refresh);
          result=compareSegments(result,base?.segments.find(s=>s.period.end===priorEnd));
          if(base?.issues.length){result.stale=true;result.issues.push(...base.issues);}
        }
      }
    } catch {result={...result,status:'error',stale:true,issues:['本期构成暂时未能加载，可以重试或查看公司公告。']};}
    if((result.status==='error'||result.stale)&&old?.status==='ready')result={...old,stale:true,issues:result.issues.length?result.issues:['本次刷新失败，显示上次核实的公告版本。']};
    await db.prepare('INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .bind(key,JSON.stringify({...result,attemptedAt:new Date().toISOString()})).run();
    return result;
  })().finally(()=>segmentPending.delete(key)));
  return segmentPending.get(key)!;
}
