import {json} from '../security';
import {marketManifest, ingestMarket} from '../market-store';
import {benchmarkPlan, ingestBenchmarks} from '../benchmark-store';
import {collectionPlan} from '../watchlist/store';
import {ingestWatchQuotes} from '../watchlist/quotes';
import {claimWork, ingest as ingestKline} from '../stock-kline/store';
import {collectorGuard, assertCollectorFence, collectorWork} from '../collector-control/store';
import {type MachineContext,readLimited} from './http';
export async function marketService(context:MachineContext):Promise<Response> {
  const {request,path,method}=context;
    if(path==='market/service/collector/work'&&method==='POST')return json(await collectorWork(request,JSON.parse(new TextDecoder().decode(await readLimited(request,2048)))));
    if(path==='market/service/stock-kline/work'&&method==='POST'){const body=JSON.parse(new TextDecoder().decode(await readLimited(request,2048)));return json(await claimWork(body,await collectorGuard(request,body.authority)));}
    if(path==='market/service/stock-kline/ingest'&&method==='POST'){const body=JSON.parse(new TextDecoder().decode(await readLimited(request,1024*1024)));return json(await ingestKline(body,await collectorGuard(request,body.authority)));}
    if(path==='market/service/watchlist'&&method==='GET'){await assertCollectorFence(await collectorGuard(request));return json(await collectionPlan());}
    if((path==='market/service/watchlist'||path==='market/service/experimental-quotes')&&method==='POST'){const body=JSON.parse(new TextDecoder().decode(await readLimited(request,128*1024)));return json(await ingestWatchQuotes(await collectionPlan(),body,await collectorGuard(request,body.authority),path.endsWith('experimental-quotes')));}
    if(path==='market/service/health'&&method==='GET')return json({authorized:true});
    if(path==='market/service/manifest'&&method==='GET')return json(await marketManifest());
    if(path==='market/service/quotes'&&method==='POST')return json(await ingestMarket(JSON.parse(new TextDecoder().decode(await readLimited(request,256*1024)))));
    if(path==='market/service/benchmarks'&&method==='GET')return json(await benchmarkPlan());
    if(path==='market/service/benchmarks'&&method==='POST')return json(await ingestBenchmarks(JSON.parse(new TextDecoder().decode(await readLimited(request,2*1024*1024)))));
    return json({error:'NOT_FOUND'},404);
}
