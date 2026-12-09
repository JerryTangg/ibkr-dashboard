// Refresh public SEC identifiers for the existing US stock directory.
import {readFile,writeFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const source = 'https://www.sec.gov/files/company_tickers.json';
const output = new URL('../backend/src/research/sec-issuers.json',import.meta.url);
const args = process.argv.slice(2);
if (args.length && (args.length!==2 || args[0]!=='--source-file'))
  throw Error('Usage: node scripts/refresh-sec-issuers.mjs [--source-file company_tickers.json]');
let data;
if (args.length) data=JSON.parse(await readFile(args[1],'utf8'));
else {
  const response=await fetch(source,{headers:{'User-Agent':'Fomo personal issuer research dashboard'},signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw Error('SEC directory HTTP '+response.status);
  data=await response.json();
}
if (!data || typeof data!=='object' || Array.isArray(data)) throw Error('Invalid SEC issuer directory');
const tickers = new Map();
for (const item of Object.values(data)) {
  if (typeof item?.ticker!=='string' || !Number.isSafeInteger(item.cik_str) || item.cik_str<=0 || item.cik_str>=1e10)
    throw Error('Invalid SEC ticker/CIK record');
  const ticker=item.ticker.replaceAll('-','.');
  if (!/^[A-Z][A-Z0-9.]{0,19}$/.test(ticker)) throw Error('Invalid SEC ticker');
  if (tickers.has(ticker) && tickers.get(ticker)!==item.cik_str) throw Error('Conflicting SEC issuer identity');
  tickers.set(ticker,item.cik_str);
}
const directory=JSON.parse(await readFile(new URL('../backend/src/watchlist/directory.json',import.meta.url),'utf8'));
const symbols=new Set(directory.filter(row=>!['HK','SH','SZ','BJ'].includes(row[0])).map(row=>row[1]));
const ciks=Object.fromEntries([...symbols].sort().filter(ticker=>tickers.has(ticker))
  .map(ticker=>[ticker,String(tickers.get(ticker)).padStart(10,'0')]));
if (!Object.keys(ciks).length) throw Error('No matching SEC issuer identities');
const temporary=fileURLToPath(output)+'.'+randomUUID()+'.tmp';
try {
  await writeFile(temporary,JSON.stringify({source,generatedAt:new Date().toISOString(),ciks},null,2)+'\n',{flag:'wx'});
  await rename(temporary,output);
} finally {await rm(temporary,{force:true});}
console.log('Matched '+Object.keys(ciks).length+' of '+symbols.size+' US listing symbols.');
