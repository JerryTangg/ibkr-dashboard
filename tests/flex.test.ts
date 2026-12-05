import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseFlexResponse,fetchFlex,FlexError,encryptCredential,decryptCredential} from '../backend/src/flex-client';
test('IBKR successful reference does not follow an arbitrary returned URL',()=>{
  assert.deepEqual(parseFlexResponse('<FlexStatementResponse><Status>Success</Status><ReferenceCode>12345</ReferenceCode><url>https://evil.test</url></FlexStatementResponse>'),{kind:'reference',reference:'12345'});
});
test('IBKR not-ready and credential failures have different retry policies',()=>{
  for(const [code,retry] of [['1019',true],['1018',true],['1012',false],['1015',false]] as const){assert.throws(()=>parseFlexResponse(`<FlexStatementResponse><Status>Fail</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>private raw text</ErrorMessage></FlexStatementResponse>`),(e:FlexError)=>e.retryable===retry&&!e.message.includes('private raw text'));}
});
test('requests use only the fixed official HTTPS endpoint and requested date range',async()=>{
  let target:URL|undefined;
  const mock=async(input:RequestInfo|URL,init?:RequestInit)=>{target=new URL(String(input));assert.equal(new Headers(init?.headers).get('User-Agent'),'Java');assert.equal(init?.redirect,'manual');return new Response('<FlexStatementResponse><Status>Success</Status><ReferenceCode>12345</ReferenceCode></FlexStatementResponse>');};
  await fetchFlex('test-token','6789','SendRequest',{from:'20261016',to:'20261018'},mock as typeof fetch);
  assert.equal(target!.origin,'https://ndcdyn.interactivebrokers.com');assert.equal(target!.searchParams.get('fd'),'20261016');assert.equal(target!.searchParams.get('td'),'20261018');assert.equal(target!.searchParams.get('v'),'3');
});
test('redirect responses stop before credentials can reach another endpoint',async()=>{
  let requests=0;
  const mock=async(_input:RequestInfo|URL,init?:RequestInit)=>{requests++;assert.equal(init?.redirect,'manual');return new Response(null,{status:302,headers:{Location:'https://unexpected.test/?t=secret-token'}});};
  await assert.rejects(()=>fetchFlex('secret-token','1','SendRequest',undefined,mock as typeof fetch),(e:FlexError)=>e.code==='UNEXPECTED_REDIRECT'&&!e.retryable&&!e.message.includes('secret-token'));
  assert.equal(requests,1);
});
test('network errors do not expose credential URLs',async()=>{
  await assert.rejects(()=>fetchFlex('secret-token','1','SendRequest',undefined,(async()=>{throw Error('https://ibkr.test?t=secret-token');}) as typeof fetch),(e:FlexError)=>e.code==='NETWORK_ERROR'&&!e.message.includes('secret-token'));
});
test('credential encryption round trips and rejects modified ciphertext',async()=>{
  const key='a'.repeat(64),token='12345678901234567890';const encrypted=await encryptCredential(token,key);
  assert.equal(await decryptCredential(encrypted,key),token);assert.ok(!JSON.stringify(encrypted).includes(token));
  encrypted.ciphertext[0]^=1;await assert.rejects(()=>decryptCredential(encrypted,key));
});
