// Run against loopback, or an owner-private Site with a dispatch bearer token
// supplied once over hidden stdin. No credentials are written to files.
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {hiddenJson} from './private-input.mjs';
const url=process.argv[2],root=process.argv[3]||'private';
if(!url)throw Error('Usage: node scripts/seed.mjs <site-origin> <private-xml-directory> [--service]');
const origin=new URL(url),local=origin.origin==='http://127.0.0.1:8787';
if(origin.href!==origin.origin+'/'||(!local&&(origin.protocol!=='https:'||!origin.hostname.endsWith('.chatgpt.site'))))throw Error('Expected bare loopback or owner-private Sites origin');
const config=await hiddenJson('Ready for private service credential JSON on stdin (input is hidden).');
if(!/^[a-f0-9]{64}$/.test(config.seed_token||'')||(!local&&!config.token))throw Error('Missing scoped seed or platform credential');
const headers={'X-Fomo-Service-Token':config.seed_token,...(config.token?{'OAI-Sites-Authorization':`Bearer ${config.token}`}:{})},hashes=[];
const privateFetch=(path,init={})=>fetch(origin.origin+path,{...init,redirect:'error'});
for(const file of (await readdir(root)).filter(f=>f.endsWith('.xml')).sort()){
  const r=await privateFetch(`/api/v1/seed?name=${encodeURIComponent(file)}`,{method:'POST',headers:{...headers,'Content-Type':'application/xml'},body:await readFile(`${root}/${file}`)});
  if(!r.ok)throw Error(`Upload failed: ${r.status}`);
  const body=await r.json();hashes.push(body.hash);console.log(JSON.stringify({file,duplicate:body.duplicate,uploaded:true}));
}
const key='seed-'+createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
const commit=await privateFetch('/api/v1/seed?action=commit',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({hashes,key})});
if(!commit.ok)throw Error(`Commit failed: ${commit.status}`);
const job=await commit.json();console.log(JSON.stringify({jobId:job.id,status:job.status}));
for(let attempt=0;attempt<30;attempt++){
  const r=await privateFetch(`/api/v1/seed?action=status&id=${job.id}`,{method:'POST',headers});
  if(!r.ok)throw Error(`Status failed: ${r.status}`);
  const result=await r.json();
  if(['published','quarantined','failed'].includes(result.job?.status)){console.log(JSON.stringify(result,null,2));if(result.job.status!=='published')process.exitCode=1;break;}
  if(attempt===29)throw Error('Import still running; inspect durable job state.');
  await new Promise(resolve=>setTimeout(resolve,1000));
}
