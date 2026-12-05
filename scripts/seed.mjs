// Run against loopback, or an owner-private Site with a dispatch bearer token
// supplied once over hidden stdin. No credentials are written to files.
import {readFile,readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
const url=process.argv[2],root=process.argv[3]||'private';
if(!url)throw Error('Usage: node scripts/seed.mjs <site-origin> <private-xml-directory> [--service]');
let token='';
if(process.argv.includes('--service')){
  if(process.stdin.isTTY)execFileSync('stty',['-echo'],{stdio:['inherit','inherit','inherit']});
  process.stdout.write('Ready for private service credential JSON on stdin (input is hidden).\n');
  const rl=createInterface({input:process.stdin,terminal:false});
  for await(const line of rl){token=JSON.parse(line).token;rl.close();break;}
  if(process.stdin.isTTY)execFileSync('stty',['echo'],{stdio:['inherit','inherit','inherit']});
}
const headers=token?{'OAI-Sites-Authorization':`Bearer ${token}`}:{},hashes=[];
for(const file of (await readdir(root)).filter(f=>f.endsWith('.xml')).sort()){
  const r=await fetch(`${url}/api/v1/seed?name=${encodeURIComponent(file)}`,{method:'POST',headers:{...headers,'Content-Type':'application/xml'},body:await readFile(`${root}/${file}`)});
  if(!r.ok)throw Error(`Upload failed: ${r.status} ${await r.text()}`);
  const body=await r.json();hashes.push(body.hash);console.log(JSON.stringify({file,duplicate:body.duplicate,uploaded:true}));
}
const commit=await fetch(`${url}/api/v1/seed?action=commit`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({hashes,key:`seed-${hashes.join('-')}`})});
if(!commit.ok)throw Error(`Commit failed: ${commit.status} ${await commit.text()}`);
const job=await commit.json();console.log(JSON.stringify({jobId:job.id,status:job.status}));
for(let attempt=0;attempt<30;attempt++){
  const r=await fetch(`${url}/api/v1/seed?action=status&id=${job.id}`,{method:'POST',headers});
  if(!r.ok)throw Error(`Status failed: ${r.status}`);
  const result=await r.json();
  if(['published','quarantined','failed'].includes(result.job?.status)){console.log(JSON.stringify(result,null,2));if(result.job.status!=='published')process.exitCode=1;break;}
  if(attempt===29)throw Error('Import still running; inspect durable job state.');
  await new Promise(resolve=>setTimeout(resolve,1000));
}
