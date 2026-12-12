import {build} from 'vite';
import {gzipSync} from 'node:zlib';
import {mkdir,writeFile} from 'node:fs/promises';
import type {OutputChunk,RolldownOutput} from 'rolldown';

const grouped=process.argv.includes('--group-icons');
const result=await build({configFile:'frontend/vite.config.ts',logLevel:'silent',build:{write:false,...(grouped?{rolldownOptions:{output:{codeSplitting:{includeDependenciesRecursively:false,groups:[{name:'business-icons',test:/node_modules\/lucide-react\/dist\/esm\/icons\/(?!(?:eye(?:-off)?|chevron-(?:left|right)|search|x)\.js)/}]}}}}:{})}}) as RolldownOutput;
const chunks=result.output.filter((item):item is OutputChunk=>item.type==='chunk'),byFile=new Map(chunks.map(chunk=>[chunk.fileName,chunk]));
const entry=chunks.find(chunk=>chunk.isEntry)!;
const find=(path:string)=>chunks.find(chunk=>chunk.facadeModuleId?.endsWith(path))||chunks.find(chunk=>Object.keys(chunk.modules).some(id=>id.endsWith(path)));
const closure=(roots:(OutputChunk|undefined)[])=>{const seen=new Set<string>();const visit=(chunk:OutputChunk)=>{if(seen.has(chunk.fileName))return;seen.add(chunk.fileName);for(const name of chunk.imports){const next=byFile.get(name);if(next)visit(next);}};for(const chunk of roots)if(chunk)visit(chunk);return [...seen].map(name=>byFile.get(name)!);};
const stats=(roots:(OutputChunk|undefined)[])=>{
  const used=closure(roots),css=new Set(used.flatMap(chunk=>[...((chunk as any).viteMetadata?.importedCss||[]) as string[]]));
  return {jsRequests:used.length,jsGzip:used.reduce((sum,chunk)=>sum+gzipSync(chunk.code).byteLength,0),cssRequests:css.size,
    cssGzip:result.output.filter(item=>item.type==='asset'&&css.has(item.fileName)).reduce((sum,item)=>sum+gzipSync((item as any).source).byteLength,0),files:used.map(chunk=>chunk.fileName),
    modules:used.flatMap(chunk=>Object.keys(chunk.modules).filter(id=>id.includes('/frontend/src/')).map(id=>id.slice(id.indexOf('/frontend/src/')+1)))};
};
const dashboard=find('/frontend/src/dashboard.tsx');
const measurement={locked:stats([entry]),overview:stats([entry,dashboard,find('/frontend/src/modules/overview/page-view.tsx')]),positions:stats([entry,dashboard,find('/frontend/src/modules/positions/page-view.tsx')]),reports:stats([entry,dashboard,find('/frontend/src/modules/reports/page-view.tsx')]),backendModules:chunks.flatMap(chunk=>Object.keys(chunk.modules).filter(id=>id.includes('/backend/src/')))};
const at=process.argv.indexOf('--output');if(at>=0){const path=process.argv[at+1];if(!path?.startsWith('private/'))throw Error('Measurements must remain in private/');await mkdir(path.slice(0,path.lastIndexOf('/')),{recursive:true});await writeFile(path,JSON.stringify(measurement,null,2));}
console.log(JSON.stringify(Object.fromEntries(Object.entries(measurement).map(([key,value])=>[key,Array.isArray(value)?value:(({modules:_,files:__,...summary})=>summary)(value)])),null,2));
