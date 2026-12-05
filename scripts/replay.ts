import {readFile,writeFile,readdir} from 'node:fs/promises';
import {parseSource,replay} from '../lib/accounting';
const root=process.argv[2]||'private';
const inputs=[];
for(const file of (await readdir(root)).filter(f=>f.endsWith('.xml')).sort()) inputs.push(await parseSource(new Uint8Array(await readFile(`${root}/${file}`)),file));
const before=performance.now();const snapshot=replay(inputs);
await writeFile('private/snapshot.json',JSON.stringify(snapshot,null,2));
console.log(JSON.stringify({status:snapshot.status,days:snapshot.days.length,nav:snapshot.days.at(-1)?.nav,options:snapshot.options.length,checks:snapshot.checks,differences:snapshot.differences.slice(0,3),ms:Math.round(performance.now()-before)},null,2));
if(snapshot.status!=='passed')process.exitCode=1;
