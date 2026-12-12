import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

test('storage foundations cannot reach publishing and archive, views and publication have no runtime cycles', async () => {
  const result=await build({entryPoints:['backend/src/index.ts'],bundle:true,write:false,metafile:true,platform:'node',format:'esm',external:['cloudflare:workers','node:*']});
  const inputs=result.metafile!.inputs,graph=new Map(Object.entries(inputs).filter(([file])=>file.startsWith('backend/')).map(([file,value])=>[file,value.imports.filter(edge=>!edge.external&&edge.kind==='import-statement'&&edge.path.startsWith('backend/')).map(edge=>edge.path)]));
  const reachable=(start:string)=>{const seen=new Set<string>(),visit=(file:string)=>{if(seen.has(file))return;seen.add(file);for(const next of graph.get(file)||[])visit(next);};visit(start);return seen;};
  for(const name of ['store','source-archive','ledger-views']) {
    const start=`backend/src/${name}.ts`;
    for(const next of graph.get(start)||[])assert.ok(!reachable(next).has(start),`${start} has a runtime cycle through ${next}`);
  }
  for(const file of graph.keys())if(file.startsWith('backend/src/storage/'))for(const dependency of reachable(file))assert.ok(!/backend\/src\/(store|routes|ledger-views|source-archive)\.ts$/.test(dependency),`${file} reaches ${dependency}`);
  const quote=await build({stdin:{contents:"export {readQuotes} from './backend/src/watchlist/quotes';",resolveDir:process.cwd()},bundle:true,write:false,metafile:true,platform:'node',format:'esm',external:['cloudflare:workers','node:*']});
  assert.ok(!Object.keys(quote.metafile!.inputs).includes('backend/src/store.ts'));
});
