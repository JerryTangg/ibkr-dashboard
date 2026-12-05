import {XMLParser,XMLValidator} from 'fast-xml-parser';
import {AccountingError} from './accounting';
export class FlexError extends AccountingError{
  constructor(code:string,message:string,public retryable=false){super(code,message);}
}
const messages:Record<string,string>={'1003':'请求期间的 IBKR 报表尚不可用，请检查截止日期或稍后重试','1011':'Flex 服务未启用','1012':'Flex Token 已过期，请更新凭证','1013':'Token 的 IP 限制不允许当前服务访问','1014':'Query ID 无效，请确认与 Token 属于同一账户','1015':'Flex Token 无效','1016':'账户无效','1018':'IBKR 请求频率受限，稍后重试','1019':'IBKR 正在生成报表','1020':'IBKR 无法验证请求，请检查查询配置'};
const retryable=new Set(['1001','1003','1004','1005','1006','1007','1008','1009','1018','1019','1021']);
export function parseFlexResponse(text:string):{kind:'report'}|{kind:'reference';reference:string}{
  if(/<!\s*(DOCTYPE|ENTITY)/i.test(text)||XMLValidator.validate(text)!==true)throw new FlexError('INVALID_IBKR_RESPONSE','IBKR 返回了无效 XML');
  if(/<FlexQueryResponse[\s>]/.test(text))return {kind:'report'};
  const n=new XMLParser({ignoreAttributes:false,parseTagValue:false,parseAttributeValue:false}).parse(text).FlexStatementResponse;
  if(!n)throw new FlexError('INVALID_IBKR_RESPONSE','未收到 Flex 报表，请确认查询格式为 XML');
  if(n.Status==='Success'&&/^\d{1,40}$/.test(String(n.ReferenceCode)))return {kind:'reference',reference:String(n.ReferenceCode)};
  const code=String(n.ErrorCode||'UNKNOWN');
  throw new FlexError(`IBKR_${code}`,messages[code]||`IBKR 暂时无法提供报表（代码 ${code.replace(/[^0-9A-Z_]/g,'').slice(0,20)}）`,retryable.has(code));
}
export async function fetchFlex(token:string,queryOrReference:string,kind:'SendRequest'|'GetStatement',range?:{from:string;to:string},fetcher:typeof fetch=fetch):Promise<{text:string;result:ReturnType<typeof parseFlexResponse>}>{
  const url=new URL(`https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/${kind}`);
  url.search=new URLSearchParams({t:token,q:queryOrReference,v:'3',...(range?{fd:range.from,td:range.to}:{})}).toString();
  try{
    // Workers supports manual/follow, but rejects redirect:'error' before sending.
    // Inspect redirects ourselves so a credential-bearing URL is never followed.
    const response=await fetcher(url,{headers:{'User-Agent':'Java','Accept':'application/xml'},redirect:'manual',signal:AbortSignal.timeout(20000)});
    if(response.status>=300&&response.status<400)throw new FlexError('UNEXPECTED_REDIRECT','IBKR 接口返回了未预期的跳转，请检查官方服务状态');
    if(!response.ok)throw new FlexError(`HTTP_${response.status}`,`IBKR 服务暂时不可用（HTTP ${response.status}）`,response.status===429||response.status>=500);
    if(Number(response.headers.get('content-length')||0)>20*1024*1024)throw new FlexError('REPORT_TOO_LARGE','报表超过 20 MB，请缩短查询期间');
    const reader=response.body?.getReader();if(!reader)throw new FlexError('EMPTY_RESPONSE','IBKR 返回空响应',true);
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>20*1024*1024){await reader.cancel();throw new FlexError('REPORT_TOO_LARGE','报表超过 20 MB，请缩短查询期间');}chunks.push(r.value);}
    const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
    const text=new TextDecoder().decode(bytes);return {text,result:parseFlexResponse(text)};
  }catch(e){if(e instanceof FlexError)throw e;throw new FlexError('NETWORK_ERROR','连接 IBKR 超时或网络暂时不可用',true);}
}
export async function encryptCredential(token:string,key:string){
  if(!/^[a-f0-9]{64}$/.test(key))throw new AccountingError('ENCRYPTION_NOT_CONFIGURED','服务器尚未配置凭证加密密钥');
  const cryptoKey=await crypto.subtle.importKey('raw',Uint8Array.from(key.match(/../g)!,b=>parseInt(b,16)),{name:'AES-GCM'},false,['encrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode('ibkr-flex-v1')},cryptoKey,new TextEncoder().encode(token)));
  return {iv:Array.from(iv),ciphertext:Array.from(encrypted),version:1};
}
export async function decryptCredential(value:{iv:number[];ciphertext:number[]},key:string){
  try{const cryptoKey=await crypto.subtle.importKey('raw',Uint8Array.from(key.match(/../g)!,b=>parseInt(b,16)),{name:'AES-GCM'},false,['decrypt']);const result=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(value.iv),additionalData:new TextEncoder().encode('ibkr-flex-v1')},cryptoKey,new Uint8Array(value.ciphertext));return new TextDecoder().decode(result);}catch{throw new AccountingError('CREDENTIAL_DECRYPT_FAILED','凭证暂时无法解密，请重新配置连接');}
}
