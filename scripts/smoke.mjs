// Mutates only a loopback test database. Never run against a production origin.
import assert from 'node:assert/strict';
const origin='http://127.0.0.1:5175',headers={Cookie:'__ibkr_local=1',Origin:origin,'Content-Type':'application/json'};
const get=async(path)=>{const r=await fetch(`${origin}/api/v1/${path}`,{headers});assert.equal(r.status,200,path);return r.json();};
const post=async(path,body,extra={})=>fetch(`${origin}/api/v1/${path}`,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
const wait=async(id)=>{for(let i=0;i<30;i++){const status=await get('status'),j=status.jobs.find(j=>j.id===id);if(j&&['published','quarantined','failed'].includes(j.status))return j;await new Promise(r=>setTimeout(r,300));}throw Error('Job did not terminate');};
assert.equal((await fetch(`${origin}/api/v1/data`)).status,401);
const before=await get('data');assert.equal(before.days.length,207);
assert.equal((await post('rollback',{snapshotId:before.snapshotId},{Origin:'https://cross-origin.test'})).status,403);
const invalid=await fetch(`${origin}/api/v1/sources?name=synthetic-invalid.xml`,{method:'POST',headers:{...headers,'Content-Type':'application/xml'},body:'<invalid/>'});assert.equal(invalid.status,200);const {hash}=await invalid.json();
const rejected=await (await post('imports',{hashes:[hash]},{'Idempotency-Key':crypto.randomUUID()})).json();assert.equal((await wait(rejected.id)).status,'quarantined');assert.equal((await get('data')).snapshotId,before.snapshotId);
const replay=await (await post('imports',{hashes:before.sources.map(s=>s.hash)},{'Idempotency-Key':crypto.randomUUID()})).json();assert.equal((await wait(replay.id)).status,'published');
const after=await get('data');assert.equal(after.trades.length,before.trades.length);assert.notEqual(after.snapshotId,before.snapshotId);
assert.equal((await post('rollback',{snapshotId:before.snapshotId})).status,200);assert.equal((await get('data')).snapshotId,before.snapshotId);
console.log(JSON.stringify({unauthenticated:401,crossOrigin:403,invalidImport:'quarantined',previousSnapshotPreserved:true,duplicateReplay:'no duplicate trades',rollback:'passed',days:207,nav:after.days.at(-1).nav}));
