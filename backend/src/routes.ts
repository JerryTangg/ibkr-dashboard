import {env} from 'cloudflare:workers';
import {authorize,json} from './security';
import {AccessError,accessFailure,handleAccess,requireAccess,requireCsrf,sessionState} from './access';
import {requireService} from './service-access';
import {handleDailyService} from './daily-service';
import {AccountingError} from './accounting-error';
import {ViewError} from './ledger-views';
import {KlineError} from './stock-kline/domain';
import {accountRoutes,seedRoute} from './routes/account';
import {marketRoutes} from './routes/market';
import {reportsRoutes} from './routes/reports';
import {researchRoutes} from './routes/research';
import {marketService} from './routes/machine';
import type {RouteContext} from './routes/http';
async function handle(request:Request) {
  const url=new URL(request.url),path=url.pathname.replace(/^\/api\/v1\//,''),method=request.method;
  const actor=authorize(request);
  if(path.startsWith('daily/service/'))return handleDailyService(request,path.slice('daily/service/'.length));
  if(path.startsWith('market/service/')) {
    await requireService(request,env,'market');
    return marketService({kind:'market',request,url,path,method});
  }
  if(path==='seed'&&method==='POST') {await requireService(request,env,'seed');return seedRoute(request,url);}
  if(request.headers.has('x-fomo-service-token'))return json({error:'SERVICE_SCOPE_REJECTED'},403);
  if(!actor)return json({error:'UNAUTHENTICATED',message:'请先登录 ChatGPT'},401);
  if(path.startsWith('access/'))return handleAccess(request,env,actor,path);
  const session=await requireAccess(request,env,actor);
  if(!['GET','HEAD'].includes(method))requireCsrf(request,session,env);
  const context:RouteContext={kind:'interactive',request,url,path,method,actor,session};
  for(const route of [marketRoutes,reportsRoutes,researchRoutes,accountRoutes]) {
    const response=await route(context);if(response)return response;
  }
  return json({error:'NOT_FOUND'},404);
}
export async function handleApi(request:Request) {
  try{
    const response=await handle(request),path=new URL(request.url).pathname;
    if(!path.startsWith('/api/v1/access/')&&!path.startsWith('/api/v1/market/service/')&&!path.startsWith('/api/v1/daily/service/')&&path!=='/api/v1/seed'&&response.ok){
      // A long response may finish after expiration or reset. Recheck before
      // handing its body to the browser; polling itself never touches activity.
      const state=sessionState(await requireAccess(request,env,authorize(request)!));
      const headers=new Headers(response.headers);headers.set('X-Fomo-Expires-At',String(state.expiresAt));
      return new Response(response.body,{status:response.status,headers});
    }
    return response;
  }catch(e){
    if(e instanceof KlineError)return json({error:e.code,message:e.message},e.status);
    if(e instanceof ViewError)return json({error:e.code,message:e.message},e.status);
    if(e instanceof AccessError)return accessFailure(e);
    if(e instanceof AccountingError)return json({error:e.code,message:e.message},e.code==='SNAPSHOT_CHANGED'?409:422);
    if(e instanceof SyntaxError)return json({error:'INVALID_JSON',message:'请求格式无效'},400);
    return json({error:'SERVICE_UNAVAILABLE',message:'服务暂时不可用，请稍后重试'},503);
  }
}

