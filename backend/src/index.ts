import {handleApi} from './routes';
import {noStore} from './security';
import {handleDailyMcp} from './daily-mcp';
export default {
  async fetch(original:Request,env:Cloudflare.Env):Promise<Response>{
    let request=original;const url=new URL(request.url);
    // Local auth exists only on loopback with an explicit local-only binding.
    // Production has no such binding and relies on Sites dispatch identity.
    if(env.LOCAL_DEVELOPMENT==='1' && ['127.0.0.1','localhost'].includes(url.hostname)){
      if(['/signin-with-chatgpt','/signout-with-chatgpt'].includes(url.pathname)){
        const signedIn=url.pathname==='/signin-with-chatgpt',value=url.searchParams.get('return_to')||'/';
        const next=value.startsWith('/')&&!value.startsWith('//')?value:'/';
        return new Response(null,{status:302,headers:{...noStore,Location:`${env.APP_ORIGIN}${next}`,'Set-Cookie':`__ibkr_local=${signedIn?'1':''}; Path=/; HttpOnly; SameSite=Lax${signedIn?'':'; Max-Age=0'}`}});
      }
      const headers=new Headers(request.headers);for(const key of [...headers.keys()])if(key.startsWith('oai-authenticated-user-'))headers.delete(key);
      if(/(?:^|;\s*)__ibkr_local=1(?:;|$)/.test(request.headers.get('cookie')||'')){headers.set('oai-authenticated-user-id','local_owner');headers.set('oai-authenticated-user-email','owner@local.test');}
      request=new Request(request,{headers});
    }
    if(url.pathname==='/mcp')return handleDailyMcp(request);
    if(url.pathname.startsWith('/api/v1/'))return handleApi(request);
    if(!env.ASSETS)return new Response('API service. Frontend runs separately.',{status:404});
    // Sites may not apply the SPA fallback from the build's Wrangler metadata.
    // Resolve known client routes explicitly so bookmarks and refreshes work.
    const clientRoute=['/watchlist','/positions','/more','/reports','/options','/cash','/cash/transactions','/data'].includes(url.pathname.replace(/\/$/,''))
      || /^\/watchlist\/[^/]+\/research\/?$/.test(url.pathname);
    let assetRequest=request;
    if(clientRoute && ['GET','HEAD'].includes(request.method)){
      const entryUrl=new URL(request.url);entryUrl.pathname='/';entryUrl.search='';
      assetRequest=new Request(entryUrl,request);
    }
    const response=await env.ASSETS.fetch(assetRequest);
    const headers=new Headers(response.headers);
    headers.set('Cache-Control','private, no-store, max-age=0');
    headers.set('X-Content-Type-Options','nosniff');headers.set('Referrer-Policy','same-origin');
    headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'");
    return new Response(response.body,{status:response.status,headers});
  }
};
