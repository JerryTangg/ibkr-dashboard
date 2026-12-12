import {json} from '../security';
import {marketView} from '../market-store';
import {addStock, editStocks, watchView} from '../watchlist/store';
import {searchInstruments} from '../watchlist/catalog';
import {readDisclosures} from '../research/disclosure-service';
import {openView, readBars, readUpdates, releaseView, renewView, requestHistory} from '../stock-kline/store';
import {collectorStatus, takeoverCollector} from '../collector-control/store';
import {getStockQuote} from '../stock-quote/service';
import {type RouteContext,readLimited} from './http';
export async function marketRoutes(context:RouteContext):Promise<Response|null> {
  const {request,url,path,method,actor,session}=context;
  if(path==='collector'&&method==='GET')return json(await collectorStatus());
  if(path==='collector/takeover'&&method==='POST')return json(await takeoverCollector(request,JSON.parse(new TextDecoder().decode(await readLimited(request,2048))),actor));
  if((path==='stock-quote'||path==='stock-quote/experimental')&&method==='GET'){
    if([...url.searchParams.keys()].some(k=>!['listingId','query','venue'].includes(k))||[...new Set(url.searchParams.keys())].some(k=>url.searchParams.getAll(k).length!==1))return json({error:'INVALID_QUOTE_QUERY'},400);
    return json(await getStockQuote(Object.fromEntries(url.searchParams),path.endsWith('/experimental')));
  }
  if(path==='stock-kline/views'&&method==='POST')return json(await openView(JSON.parse(new TextDecoder().decode(await readLimited(request,2048))),session));
  const klineRoute=/^stock-kline\/views\/([a-f0-9-]{36})(?:\/(bars|updates|history|renew))?$/.exec(path);
  if(klineRoute){
    const [,id,op]=klineRoute;
    if(op==='bars'&&method==='GET'){const result=await readBars(id,session,url.searchParams.get('before'));return json(result,result.retryAfterMs&&result.status.connection!=='unsupported'?202:200);}
    if(op==='updates'&&method==='GET')return json(await readUpdates(id,session,url.searchParams.get('after'),url.searchParams.get('generation')));
    if(op==='history'&&method==='POST')return json(await requestHistory(id,JSON.parse(new TextDecoder().decode(await readLimited(request,1024))),session),202);
    if(op==='renew'&&method==='POST')return json(await renewView(id,session));
    if(!op&&method==='DELETE')return json(await releaseView(id,session));
  }
  if(path==='instruments/search'&&method==='GET')return json(searchInstruments(url.searchParams.get('q') || ''));
  if(path==='watchlist'&&method==='GET')return json(await watchView(actor));
  if(path==='watchlist/disclosures'&&method==='GET')return json(await readDisclosures(actor,url.searchParams.get('ids')||'',url.searchParams.get('refresh')==='1'));
  if(path==='watchlist'&&method==='PATCH')return json(await editStocks(actor,JSON.parse(new TextDecoder().decode(await readLimited(request,256*1024)))));
  const addListing=/^watchlist\/items\/([^/]+)$/.exec(path);
  if(addListing&&method==='PUT')return json(await addStock(actor,decodeURIComponent(addListing[1])));
  if(path==='market'&&method==='GET')return json(await marketView());
  return null;
}
