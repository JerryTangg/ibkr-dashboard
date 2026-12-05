import {spawnSync} from 'node:child_process';
import {cp,mkdir,writeFile,rm} from 'node:fs/promises';
await rm('dist',{recursive:true,force:true});
for(const config of ['frontend/vite.config.ts','backend/vite.config.ts']){
  const result=spawnSync(process.execPath,['node_modules/vite/bin/vite.js','build','--config',config],{stdio:'inherit'});if(result.status!==0)process.exit(result.status||1);
}
await mkdir('dist/client',{recursive:true});await cp('frontend/dist','dist/client',{recursive:true});
await writeFile('dist/server/wrangler.json',JSON.stringify({name:'ibkr-dashboard',main:'index.js',compatibility_date:'2026-05-15',compatibility_flags:['nodejs_compat'],no_bundle:true,assets:{directory:'../client',binding:'ASSETS',not_found_handling:'single-page-application',run_worker_first:true},d1_databases:[{binding:'DB',database_name:'site-creator-d1',database_id:'00000000-0000-4000-8000-000000000000'}],r2_buckets:[{binding:'BUCKET',bucket_name:'site-creator-r2'}]}));
console.log('Built independently: frontend/dist and dist/server; assembled deployment in dist/.');
