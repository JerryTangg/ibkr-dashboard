import {json} from '../security';
import {readResearch, readMaterials, readDisclosedIndicators, readStatements, readSegments} from '../research/service';
import {readEvidence} from '../research/disclosed-service';
import {statementEvidence} from '../research/issuer-store';
import {type RouteContext,readLimited} from './http';
export async function researchRoutes(context:RouteContext):Promise<Response|null> {
  const {request,url,path,method,actor,session}=context;
  const evidenceRoute=/^research\/([^/]+)\/evidence\/([a-f0-9]{64})$/.exec(path);
  if(evidenceRoute&&method==='GET') {
    let id:string;try{id=decodeURIComponent(evidenceRoute[1]);}catch{return json({error:'INVALID_LISTING',message:'证券代码无效'},400);}
    return readEvidence(id,evidenceRoute[2],url.searchParams.get('end')||'');
  }
  const statementEvidenceRoute=/^research\/([^/]+)\/statement-evidence\/([a-f0-9]{64})$/.exec(path);
  if(statementEvidenceRoute&&method==='GET') {
    let id:string;try{id=decodeURIComponent(statementEvidenceRoute[1]);}catch{return json({error:'INVALID_LISTING',message:'证券代码无效'},400);}
    return statementEvidence(id,statementEvidenceRoute[2]);
  }
  const researchRoute=/^research\/([^/]+)(\/(?:materials|disclosed-indicators|statements|segments))?$/.exec(path);
  if(researchRoute&&method==='GET'){
    let id:string;
    try {id=decodeURIComponent(researchRoute[1]);} catch {return json({error:'INVALID_LISTING',message:'证券代码无效'},400);}
    const period=url.searchParams.get('period')||'',refresh=url.searchParams.get('refresh')==='1';
    return json(researchRoute[2]==='/disclosed-indicators' ? await readDisclosedIndicators(id,period,refresh) :
      researchRoute[2]==='/statements'?await readStatements(id,period,refresh):researchRoute[2]==='/segments'?await readSegments(id,period,refresh):
      researchRoute[2] ? await readMaterials(id,period) : await readResearch(id,refresh));
  }
  return null;
}
