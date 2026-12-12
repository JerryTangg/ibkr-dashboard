import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {parseSource,replay} from '../backend/src/accounting';

// Runs only in ephemeral Miniflare storage. Outputs belong in ignored private/.
const args=process.argv.slice(2), at=args.indexOf('--output');
if(at<1 || !args[at+1]?.startsWith('private/')) throw Error('Supply input directories followed by --output private/<result>.json');
const output=args[at+1], paths=[];
for(const folder of args.slice(0,at)) for(const name of (await readdir(folder)).filter(n=>n.endsWith('.xml')).sort()) paths.push({path:folder+'/'+name,name});
const built=await build({stdin:{contents:`import {buildSourceArchive} from './backend/src/source-archive'; import {replayStatements} from './backend/src/accounting'; import {createViews,pageView,performanceView,verifyViews} from './backend/src/ledger-views'; import {canonical} from './backend/src/storage/objects'; import {optionsSummary} from './backend/src/options-store'; import {positionAverageCosts} from './backend/src/position-average-cost'; export default {async fetch(r){const hashes=await r.json();const a=await buildSourceArchive(null,hashes,async()=>{},true); const snapshot=replayStatements(a.statements,a.manifest.sources); const v=await createViews('offline',snapshot,a.statements); const head={id:'offline',as_of:snapshot.period[1],view_key:v.ref.key,view_hash:v.ref.hash}; const pages={}; for(const view of ['overview','positions','options','cash'])pages[view]=await pageView(head,new URLSearchParams({view})); await verifyViews(head,v.ref);const details={};for(const conid of Object.keys(v.manifest.details)){const detail=await pageView(head,new URLSearchParams({view:'detail',conid}));const trades=snapshot.trades.filter(t=>t.conid===conid).reverse();const ids=new Set(trades.map(t=>t.tradeID));if(canonical(detail.trades)!==canonical(trades)||canonical(detail.assignments)!==canonical(snapshot.assignments.filter(t=>t.conid===conid||ids.has(t.stockTradeId)))||canonical(detail.option)!==canonical(snapshot.options.find(t=>t.conid===conid)||null))throw Error('DETAIL_EQUIVALENCE');details[conid]=detail;} return Response.json({details,ref:a.ref,snapshot,pages,performance:await performanceView(head),originalOptions:await optionsSummary({id:'offline',data:snapshot},positionAverageCosts(snapshot))});}}`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',external:['cloudflare:workers']});
const mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',d1Databases:['DB'],r2Buckets:['BUCKET']});
try {
  const db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('BUCKET'), sources=[];
  for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()) {
    const sql=await readFile('drizzle/'+file,'utf8'); await db.batch(sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
  }
  for(const file of paths) {
    const bytes=new Uint8Array(await readFile(file.path)),source=await parseSource(bytes,file.name);
    sources.push(source); await bucket.put('sources/'+source.hash+'.xml',bytes);
    await db.prepare('INSERT OR IGNORE INTO sources VALUES(?,?,?,?,?)').bind(source.hash,source.name,source.size,'sources/'+source.hash+'.xml','offline').run();
  }
  const start=performance.now();
  const response=await mf.dispatchFetch('https://test/',{method:'POST',body:JSON.stringify(sources.map(s=>s.hash))});
  assert.equal(response.status,200,await response.clone().text());
  const archive=await response.json() as {ref:unknown;snapshot:ReturnType<typeof replay>};
  const raw=replay(sources), {generatedAt:_,...a}=archive.snapshot, {generatedAt:__,...b}=raw;
  assert.deepEqual(a,b); assert.equal(raw.status,'passed');
  await mkdir(dirname(output),{recursive:true});
  await writeFile(output,JSON.stringify({paths,hashes:sources.map(s=>s.hash),archive,raw,milliseconds:performance.now()-start,heap:process.memoryUsage().heapUsed}),{mode:0o600});
  console.log('Original XML and archived ledger equivalence passed, days='+raw.days.length);
} finally {await mf.dispose();}
